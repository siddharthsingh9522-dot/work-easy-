"""Admin ki upload ki hui directory/branch files ko Firestore me rakhta hai, taaki free server
restart hone par purani (seed) file wapas na aa jaye."""
import logging
import os

log = logging.getLogger("omsuite.backup")
STEMS = ("directory", "branch_master", "branch_find")
EXTS = (".xlsx", ".xls")


def _names():
    return [s + e for s in STEMS for e in EXTS]


def backup(store, folder, stem):
    """-> True agar cloud me save ho gaya."""
    for ext in EXTS:
        path = os.path.join(folder, stem + ext)
        if os.path.exists(path):
            try:
                with open(path, "rb") as f:
                    return store.save_file(stem + ext, f.read())
            except Exception:
                log.exception("backup failed: %s", stem)
                return False
    return False


def restore(store, folder):
    try:
        files = store.load_files()
    except Exception:
        log.exception("restore failed")
        return 0
    latest = {}
    for name, doc in files.items():
        if name in _names():
            stem = os.path.splitext(name)[0]
            if stem not in latest or doc["ts"] > latest[stem][1]["ts"]:
                latest[stem] = (name, doc)
    for stem, (name, doc) in latest.items():
        for ext in EXTS:
            old = os.path.join(folder, stem + ext)
            if os.path.exists(old):
                os.remove(old)
        with open(os.path.join(folder, name), "wb") as f:
            f.write(doc["data"])
    return len(latest)
