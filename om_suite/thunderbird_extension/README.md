# CN Query (Thunderbird extension) v1.2.0

Sirf CN Query + Party Code - mail bridge / send / match wala kuch nahi.

## CN Query
* **Mail ke andar:** 12-13 digit CN numbers underline ho jate hain. Click -> chhota CN Query, usme click -> poora CN Query tab (CN details, challan, invoice, freight, credit note, activity log).
* **Right-click:** selected CN number par right-click -> CN Query.

## Party Code
* **Mail ke andar (v1.2):** party code (hara underline) par click -> chhota popup (name, address, locations, GST, status...), usme click -> poora Party Code tab. Ye in cases me apne aap dhoondhta hai: "Party Code: 12345" / "Customer Code" / "CCode" label ke saath, label alag cell me ho, ya table ke "Party Code" column me. Bina label ke code ho to Options -> Party Code me regex pattern daalo.
* **Koi bhi code select karo** (double-click) -> "Party Code ▸" button aata hai, click karo -> details.
* Toolbar icon se party code type karke **Party Code** dabao (ya Enter - 12-13 digit ho to CN, warna Party code).
* Full page ke **Party Code** tab me CCode se search; "More filters" me name, master code, GST, booking / billing location.
* Selected text par right-click -> **Party Code: "..."**.
* ERP ke `customer.php` form ko POST karta hai (cname, ccode, lcode, blcode, mcode, custgst) aur result table dikhata hai.

## Install
Thunderbird -> Add-ons and Themes -> gear -> Debug Add-ons -> Load Temporary Add-on -> `manifest.json`.

## Setup (ek baar)
Toolbar icon -> Settings:
* CN: API URL (`https://ratecorrect.netlify.app/api/cn/{cn}`) aur Access key -> Save CN settings.
* Party Code: URL pehle se bhara hai (`...customer.php?u=39942`); chaho to default blcode daalo -> Save Party settings.

Note: purana "OM Suite Mail Bridge" install hai to usme bhi CN Query chalta hai - dono chalne par CN numbers double handle honge. Ek hi rakho.

## v1.3.0
* **CN Query ke andar Party Code:** CN details me Consignor / Consignee / Billing Party ke aage ka code (hara underline) clickable hai. Mail ke chhote CN popup me click -> party popup; poore CN Query tab me click -> Party Code tab me wahi code search ho jata hai.
