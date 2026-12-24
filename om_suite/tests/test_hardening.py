from conftest import do_signup

from core.store import user_id_for


def test_admin_signup_needs_setup_code(app):
    app.config["ADMIN_SETUP_CODE"] = "s3cret"
    c = app.test_client()
    assert do_signup(c, "Attacker", "admin@x.com").status_code == 403
    assert app.extensions["store"].get_user(user_id_for("admin@x.com")) is None


def test_password_needs_letter_and_number(app):
    assert do_signup(app.test_client(), "Ravi", "r@x.com", pw="abcdefghij").status_code == 400


def test_health_page(admin):
    assert admin.get("/admin/health").status_code == 200


def test_master_backup_roundtrip(tmp_path):
    from core import master_backup

    class Mem:
        files = {}

        def save_file(self, n, d):
            self.files[n] = {"data": d, "ts": 1}
            return True

        def load_files(self):
            return self.files

    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(), b.mkdir()
    (a / "directory.xls").write_bytes(b"new")
    (b / "directory.xlsx").write_bytes(b"seed")
    store = Mem()
    assert master_backup.backup(store, str(a), "directory")
    assert master_backup.restore(store, str(b)) == 1
    assert (b / "directory.xls").read_bytes() == b"new" and not (b / "directory.xlsx").exists()
