"""Restart simulation: FirestoreStore ke blob methods ek fake Firestore par."""
import shutil

from core import bridge_queue as bq
from core.persist import Persister
from core.store import FirestoreStore

CFG = {"SECRET_KEY": "k", "CREDENTIAL_KEY": ""}


class Snap:
    def __init__(self, d): self.d, self.exists = d, d is not None
    def to_dict(self): return self.d


class Doc:
    def __init__(self, db, path): self.db, self.path = db, path
    def get(self): return Snap(self.db.get(self.path))
    def set(self, v):
        assert len(v.get("data", b"")) < 1_000_000
        self.db[self.path] = v
    def delete(self): self.db.pop(self.path, None)
    def collection(self, n): return Col(self.db, f"{self.path}/{n}")


class Col:
    def __init__(self, db, path): self.db, self.path = db, path
    def document(self, i): return Doc(self.db, f"{self.path}/{i}")
    def stream(self):
        return [Snap(v) for k, v in self.db.items() if k.rsplit("/", 1)[0] == self.path]


def fake(db):
    s = FirestoreStore.__new__(FirestoreStore)
    s.blobs = Col(db, "blobs")
    return s


def test_data_survives_a_restart_and_deletes_follow(tmp_path):
    import os
    db, data = {}, tmp_path / "data"
    user = data / "workspaces" / "u1"
    user.mkdir(parents=True)
    big = os.urandom(2_500_000)
    (user / "state.pkl").write_bytes(big)
    bq.configure(data / "bridge")
    job = bq.enqueue_job("a@x.com", "send", {"to": ["b@x.com"]})
    p = Persister(fake(db), data, CFG)
    assert p.restore()
    p.flush()
    assert not p.error and big[:100] not in b"".join(v.get("data", b"") for v in db.values())
    writes = dict(db)
    bq.touch("a@x.com")                     # sirf poll: kuch dobara save nahi hona chahiye
    p.flush()
    assert db == writes

    shutil.rmtree(data)                     # free server restart
    p2 = Persister(fake(db), data, CFG)
    assert p2.restore()
    assert (user / "state.pkl").read_bytes() == big
    bq._inited.clear()
    bq.configure(data / "bridge")
    assert bq.get_job("a@x.com", job)["status"] == "QUEUED"

    (user / "state.pkl").unlink()
    p2.flush()
    assert "workspaces/u1/state.pkl" not in p2.store.list_blobs()


def test_failed_restore_never_deletes_cloud_data(tmp_path):
    db, data = {}, tmp_path / "data"
    (data / "workspaces" / "u").mkdir(parents=True)
    (data / "workspaces" / "u" / "a.pkl").write_bytes(b"1")
    p = Persister(fake(db), data, CFG)
    p.restore()
    p.flush()
    before = dict(db)
    shutil.rmtree(data)
    bad = Persister(fake(db), data, {"SECRET_KEY": "changed", "CREDENTIAL_KEY": ""})
    assert not bad.restore()
    bad.flush()
    assert db == before
