"""Free server ki disk restart par khali ho jati hai. Ye module user workspaces (uploads, reports,
mail drafts/status) aur mail queue ko Firestore me encrypted copy rakhta hai aur boot par wapas laata hai.

Encrypted (authenticated) isliye ki workspace files pickle hain: bina SECRET_KEY ke koi unhe badal nahi sakta.
SECRET_KEY / CREDENTIAL_KEY badalne par purana saved data nahi khulega."""
import atexit
import hashlib
import logging
import os
import sqlite3
import tempfile
import threading
import time
import zlib
from pathlib import Path

from core import insights

log = logging.getLogger("omsuite.persist")
QUEUE = "bridge/queue.db"
MAX_FILE = 30 * 1024 * 1024


class Persister:
    def __init__(self, store, data_dir, cfg, interval=15):
        self.store, self.root, self.interval = store, Path(data_dir), interval
        self.fernet = insights._fernet(cfg)
        self.known = {}                 # key -> sha of what is in the cloud
        self.ok, self.error, self.last, self.skipped = False, "", None, []
        self._lock, self._wake = threading.Lock(), threading.Event()

    # ------------------------------------------------ boot
    def restore(self):
        try:
            for key, meta in self.store.list_blobs().items():
                path = (self.root / key).resolve()
                if self.root.resolve() not in path.parents:
                    continue
                data = zlib.decompress(self.fernet.decrypt(self.store.load_blob(key)))
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                self.known[key] = meta["sha"]
            self.ok = True
        except Exception as e:  # noqa: BLE001
            # restore adhoora raha to sync band: warna khali disk cloud ka achha data mita degi
            self.error = f"Restore fail: {type(e).__name__}: {e}"
            log.exception("restore failed - cloud sync disabled")
        return self.ok

    # ------------------------------------------------ sync
    def _queue_snapshot(self):
        src = self.root / QUEUE
        if not src.exists():
            return None
        fd, tmp = tempfile.mkstemp()
        os.close(fd)
        try:
            a, b = sqlite3.connect(src, timeout=30), sqlite3.connect(tmp)
            a.backup(b)
            a.close()
            b.execute("PRAGMA journal_mode=DELETE")
            # 'seen' har poll par badalta hai; use save karne se free write quota khatam hota
            rows = []
            for table in ("jobs", "attachments"):
                rows += b.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall()
            b.execute("DELETE FROM seen")
            b.commit()
            b.close()
            return Path(tmp).read_bytes(), hashlib.sha256(repr(rows).encode()).hexdigest()
        finally:
            os.remove(tmp)

    def _current(self):
        base = self.root / "workspaces"
        for p in base.rglob("*") if base.exists() else []:
            if p.is_file() and p.suffix != ".tmp" and ".new" not in p.parts[-2]:
                try:
                    data = p.read_bytes()
                except OSError:
                    continue
                yield p.relative_to(self.root).as_posix(), data, hashlib.sha256(data).hexdigest()
        snap = self._queue_snapshot()
        if snap:
            yield QUEUE, snap[0], snap[1]

    def flush(self):
        if not self.ok:
            return
        with self._lock:
            try:
                seen, skipped = set(), []
                for key, data, sha in self._current():
                    seen.add(key)
                    if self.known.get(key) == sha:
                        continue
                    if len(data) > MAX_FILE:
                        skipped.append(key)
                        continue
                    self.store.save_blob(key, self.fernet.encrypt(zlib.compress(data, 6)), sha)
                    self.known[key] = sha
                for key in set(self.known) - seen:
                    self.store.delete_blob(key)
                    del self.known[key]
                self.error, self.skipped, self.last = "", skipped, time.time()
            except Exception as e:  # noqa: BLE001 - quota/network: agle round me phir koshish
                self.error = f"{type(e).__name__}: {e}"
                log.warning("cloud sync failed: %s", self.error)

    def poke(self):
        self._wake.set()

    def _loop(self):
        while True:
            self._wake.wait(self.interval)
            self._wake.clear()
            time.sleep(2)               # ek action ki saari files likh jaane do
            self.flush()

    def start(self):
        if self.ok:
            threading.Thread(target=self._loop, daemon=True, name="persist").start()
            atexit.register(self.flush)
