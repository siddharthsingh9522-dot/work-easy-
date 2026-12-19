"""Audit Mail: audit sheet -> one mail per recipient branch (PDA -> controlling branch), booking + incharge + CN_ENTER_BY."""
import pytest

from conftest import admin_post, do_login, do_signup
from core.store import user_id_for
from mailflows import audit_parser, controlling, directories
from test_mail_flows import api, sheet, status, tok

HEADERS = ["CN_BRANCH_CODE", "CN_CN_NO", "CN_CN_DATE", "FROM_NAME", "TO_NAME", "PARTY_NAME", "CN_ENTER_BY", "ACTUAL_WEIGHT",
           "T_WGT", "CN_RATE_PER_KG", "CN_RATE_UNIT", "T_PKG_NO", "CN_RATE_PER_KG_A", "RATE CALULATE ", "CN_BILL_NO",
           "ERROR TYPE", "ERROR"]


def row(branch, cn, enter_by, pkg=239, wgt=7887, rate=150, freight=35850, frm="MASURI", unit="PKT"):
    return [branch, cn, "18/12/2026", frm, "RAJKOT", "HERB ELEMENTZ", enter_by, 6000, wgt, rate, unit, pkg, freight, freight, None,
            "Wrong freight (PKT)", "x"]


DIRECTORY = {
    "1384": [dict(branch_name="MASURI", name="Sachin", designation="BRANCH INCHARGE", emails=["masuri@x.in"], emp_code="31804"),
             dict(branch_name="MASURI", name="Lalit", designation="OPS", emails=["masuri@x.in"], emp_code="29666")],
    "2501": [dict(branch_name="NAGPUR", name="Ranjeet", designation="BRANCH MANAGER", emails=["ranjeet@x.in"], emp_code="1"),
             dict(branch_name="NAGPUR", name="Shiv", designation="DELIVERY & BOOKING", emails=["shiv@x.in"], emp_code="2"),
             dict(branch_name="NAGPUR", name="Ops Guy", designation="BOOKING INCHARGE", emails=["ops@x.in", "ops2@x.in"], emp_code="3")],
    "1809": [dict(branch_name="ETAWAH-UP", name="Arun", designation="BRANCH INCHARGE", emails=["arun@x.in"], emp_code="4"),
             dict(branch_name="ETAWAH-UP", name="Book Man", designation="BOOKING", emails=["book@x.in"], emp_code="5")],
    "3003": [dict(branch_name="COCHIN", name="Cochin Inch", designation="BRANCH INCHARGE", emails=["cochin@x.in"], emp_code="6")],
    "1312": [dict(branch_name="OTHER", name="Sumit", designation="OPERATION", emails=["sumit@x.in"], emp_code="35096")],
    "3021": [],                                    # ALAPPUZHA: no contact at all
}
MAPPING = {
    "1384": dict(name="MASURI DASNA UTTAR PRADESH", controlling="1312"),     # normal branch WITH contacts: stays itself
    "2501": dict(name="NAGPUR", controlling="2501"),
    "1809": dict(name="ETAWAH-UP", controlling="3301"),
    "5123": dict(name="ETAWAH RP", controlling="1809"),                      # PDA by name
    "5423": dict(name="SOME BAZAR", controlling="1809"),                     # PDA by the directory's PDA sheet
    "3021": dict(name="ALAPPUZHA", controlling="3003"),                      # no contacts -> controlling branch
    "3003": dict(name="COCHIN-KERLA", controlling="3003"),
}
ROWS = [
    row(1384, 1384261003905, "35096"),                                       # single docket, enter-by in the directory
    row(2501, 2501261087922, "39478", 2, 50, 22, 44, "NAGPUR"),              # two dockets of one branch -> table mail
    row(2501, 2501261087902, "39478", 2, 50, 22, 44, "NAGPUR"),
    row(5123, 5123261000010, "5123", 28, 420, 74, 2072, "ETAWAH RP"),        # PDA  -> 1809 (together with 1809's own docket)
    row(1809, 1809261000001, "4", 3, 90, 40, 120, "ETAWAH"),
    row(5423, 5423261000383, "5423", 1, 90, 300, 300, "SOME BAZAR"),         # PDA by sheet -> 1809 as well
    row(3021, 3021261000614, "601347", 80, 2700, 18.58, 1486, "ALAPPUZHA"),
    row(2501, 2501261087922, "39478", 2, 50, 22, 44, "NAGPUR"),              # duplicate CN
]


@pytest.fixture(autouse=True)
def masters(monkeypatch):
    monkeypatch.setattr(directories, "load", lambda: DIRECTORY)
    monkeypatch.setattr(controlling, "load_mapping", lambda: MAPPING)
    monkeypatch.setattr(controlling, "pda_codes", lambda: {"5423"})


def upload_audit(c, rows=None, headers=None, **extra):
    return c.post("/mail/audit/upload", data={"csrf_token": tok(c), "signature": extra.pop("signature", "Thanks & Regards\nAditya Sharma\nEmp Code- 39942"),
                                              "report_file": (sheet(headers or HEADERS, rows or ROWS), "audit.xlsx"), **extra},
                  content_type="multipart/form-data")


@pytest.fixture()
def audit(admin):
    assert upload_audit(admin).status_code == 302
    return admin


def mail(c, code):
    return api(c, "audit", f"mail/{code}", method="get").get_json()


def preview_row(c, code):
    page = c.get("/mail/audit/preview").get_data(as_text=True)
    chunk = page.split(f'data-code="{code}"', 1)[1].split("</tr>", 1)[0]
    return chunk


# ================================================================= grouping / routing
def test_dockets_are_grouped_by_the_branch_that_is_mailed_pda_goes_to_its_controlling_branch(audit):
    rows = status(audit, "audit")["rows"]
    # 1384 (own contacts), 2501, 1809 (+ PDAs 5123 / 5423), 3003 (3021 has no contact) - and nothing for 5123 / 5423 / 3021 themselves
    assert set(rows) == {"1384", "2501", "1809", "3003"}
    assert all(r["status"] == "DRAFT" for r in rows.values())


def test_a_normal_branch_with_contacts_is_not_redirected_to_its_controlling_branch(audit):
    page = preview_row(audit, "1384")
    assert "masuri@x.in" in page and "controlling branch" not in page         # mailed itself, not through branch 1312


def test_pda_dockets_are_merged_into_the_controlling_branchs_mail(audit):
    m = mail(audit, "1809")
    assert m["subject"] == "Audit Query - Freight Rate Confirmation - CN 5123261000010/5423261000383 (3 dockets)"
    for cn in ("5123261000010", "1809261000001", "5423261000383"):
        assert cn in m["text"]


def test_upload_message_counts_routed_and_duplicate_dockets(admin):
    r = upload_audit(admin)
    assert r.status_code == 302
    page = admin.get("/mail/audit/").get_data(as_text=True)
    assert "docket(s) → 4 mail(s)" in page and "PDA / contact-less branch se controlling branch ko gaye" in page and "duplicate CN hataye" in page


# ================================================================= recipients
def test_recipients_are_booking_persons_incharge_and_the_cn_enter_by_person(audit):
    p2501 = preview_row(audit, "2501")
    assert all(e in p2501 for e in ("ranjeet@x.in", "shiv@x.in", "ops@x.in", "ops2@x.in"))
    p1384 = preview_row(audit, "1384")
    assert "masuri@x.in" in p1384 and "sumit@x.in" in p1384                  # incharge + CN_ENTER_BY 35096 (emp code)
    p1809 = preview_row(audit, "1809")
    assert "arun@x.in" in p1809 and "book@x.in" in p1809


def test_cn_enter_by_missing_in_the_directory_is_flagged_not_fatal(audit):
    assert "CN_ENTER_BY directory me nahi: 39478" in preview_row(audit, "2501")


def test_each_address_is_used_once(audit):
    em = preview_row(audit, "1384").split('class="em" value="', 1)[1].split('"', 1)[0]
    assert em.lower().count("masuri@x.in") == 1


def test_a_contact_less_branch_goes_through_its_controlling_branch(audit):
    page = preview_row(audit, "3003")
    assert "cochin@x.in" in page and "3021 ALAPPUZHA" in page


# ================================================================= mail content
def test_single_docket_mail_has_the_agreed_format(audit):
    m = mail(audit, "1384")
    assert m["subject"] == "Audit Query - Freight Rate Confirmation - CN 1384261003905"
    t = m["text"]
    assert t.startswith("Dear Sir,")
    assert "the below-mentioned docket has been booked with a Rate Per Unit of ₹150.00 per Packet." in t
    for line in ("CN No.: 1384261003905", "Total Weight: 7887.00 KG", "Total Packages: 239", "Unit Type: Packet",
                 "Rate Per Unit: ₹150.00", "Freight Amount: ₹35850.00"):
        assert line in t
    assert "freight rate of ₹150.00 per Packet has been applied correctly as per the applicable Rate Card." in t
    assert "Your confirmation is required to resolve the Audit Team's query." in t
    assert t.rstrip().endswith("Thanks & Regards\nAditya Sharma\nEmp Code- 39942")
    assert "<ul>" in m["html"] and "Docket Details" in m["html"] and "<table" not in m["html"]


def test_multi_docket_mail_has_the_table_up_to_cn_bill_no_without_the_audit_columns(audit):
    m = mail(audit, "2501")
    assert "As per my observation, some dockets have been booked with a lower number of packets" in m["text"]
    assert "Kindly check the attached docket details" in m["text"]
    assert m["html"].count("<tr>") == 3                                       # header + the 2 dockets (the duplicate CN is gone)
    assert "CN_BILL_NO" in m["html"] and "ERROR TYPE" not in m["html"] and "Wrong freight" not in m["html"]


def test_a_docket_of_a_pda_says_where_it_was_booked(audit):
    t = mail(audit, "3003")["text"]                                           # single docket booked at 3021, mailed to 3003
    assert "Booking Branch: 3021 - ALAPPUZHA" in t
    assert "Booking Branch" not in mail(audit, "1384")["text"]


def test_signature_defaults_to_regards_and_name_and_is_remembered(admin):
    upload_audit(admin, signature="")
    assert "Regards,\nAdmin" in mail(admin, "1384")["text"]
    upload_audit(admin, signature="Best,\nAudit Desk")
    assert "Best,\nAudit Desk" in admin.get("/mail/audit/").get_data(as_text=True)


# ================================================================= send path (shared machinery)
def test_audit_mail_goes_through_confirm_and_test_send(audit):
    api(audit, "audit", "confirm", {"selected": ["1384"]})
    r = api(audit, "audit", "send/1384", {"test": True, "test_to": "me@x.in", "via": "tb"}).get_json()
    assert r["ok"] and r["status"] == "queued_thunderbird"
    assert status(audit, "audit")["rows"]["1384"]["status"] == "QUEUED"        # a test never changes the row


def test_a_user_needs_the_audit_mail_module(app, admin):
    uid = lambda email: user_id_for(email)  # noqa: E731
    bob = app.test_client()
    do_signup(bob, "Bob", "bob@x.com")
    admin_post(admin, f"/admin/users/{uid('bob@x.com')}/action", action="approve", modules="paid_topay")
    do_login(bob, "bob@x.com")
    assert bob.get("/mail/audit/").status_code == 403
    admin_post(admin, f"/admin/users/{uid('bob@x.com')}/action", action="save_modules", modules=["paid_topay", "audit_mail"])
    assert bob.get("/mail/audit/").status_code == 200


def test_bad_sheet_gives_a_clear_message(admin):
    r = upload_audit(admin, rows=[[1, 2]], headers=["A", "B"])
    assert r.status_code == 302
    assert "CN_BRANCH_CODE" in admin.get("/mail/audit/").get_data(as_text=True)


# ================================================================= units
def test_route_branch_rules():
    d, m = DIRECTORY, MAPPING
    assert audit_parser.route_branch("5123", d, m, set(), "ETAWAH RP")[0] == "1809"
    assert audit_parser.route_branch("5423", d, m, {"5423"})[0] == "1809"
    assert audit_parser.route_branch("1384", d, m, set())[0] == "1384"
    assert audit_parser.route_branch("3021", d, m, set())[0] == "3003"
    assert audit_parser.route_branch("9999", d, m, set(), "X")[0] == "9999"     # unknown branch: stays


def test_amount_formats():
    from mailflows import audit_mail as am
    assert am.money("150") == "₹150.00" and am.money(35850.0) == "₹35850.00" and am.weight("7887") == "7887.00 KG"
    assert am.count("239.0") == "239" and am.unit_label("PKT") == "Packet" and am.unit_label("") == "Unit"
