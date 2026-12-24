"""Browser test (playwright): python tests/js/cnquery_ui.py"""
import json
import pathlib

from playwright.sync_api import sync_playwright

PAGE = pathlib.Path(__file__).parents[2] / "static/modules/paid_topay/cnquery.html"


def api(route):
    url = route.request.url
    if url.startswith("https://page.test/") and "/api/cn/" not in url:
        return route.fulfill(body=PAGE.read_text(encoding="utf-8"), content_type="text/html")
    if "/api/cn/" in url:
        cn = url.rsplit("/", 1)[1]
        main = {"cnNo": cn, "currentStatus": "Delivered", "lorryNo": "HR55A1234",
                "vehicleTypeName" if cn.endswith("2") else "lorryType": "FTL" if cn.endswith("2") else "PART LOAD"}
        return route.fulfill(body=json.dumps({"status": "success", "data": {"main": main}}),
                             content_type="application/json", headers={"Access-Control-Allow-Origin": "*"})
    return route.abort()


with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("**/*", api)
    pg.goto("https://page.test/cn")
    pg.click("[data-tab=bulk]")
    pg.uncheck("#billFb")
    pg.fill("#paste", "5723261001501, 5723261001502 5723261001502 abc")
    pg.click("#pasteBtn")
    assert "1 duplicate" in pg.inner_text("#loadInfo")
    pg.check("#appendMode")
    pg.fill("#paste", "1308251024203")
    pg.click("#pasteBtn")
    assert pg.locator("#cnChips [data-rm]").count() == 3
    pg.click("[data-rm='1308251024203']")
    pg.click("#startBtn")
    pg.wait_for_function("document.querySelector('#progText').textContent.startsWith('2 / 2')")
    table = pg.inner_text("#tbl")
    assert "FTL" in table and "PART LOAD" in table, table
    pg.select_option("#ltSel", "FTL")
    assert pg.locator("#tbl tbody tr").count() == 1
    pg.reload()
    pg.click("[data-tab=bulk]")
    assert pg.locator("#cnChips [data-rm]").count() == 2
    assert not errors, errors
    print("CN Query UI test OK")
    b.close()
