# OM Suite Mail Bridge (Thunderbird extension) v2.2.0

Ek hi extension jo pehle ke do extensions ("Auto Bill Intelligence Bridge" aur "OM Report AI Mail Bridge") ki jagah leta hai.
Purane dono ko remove kar dein.

## Ye kya karta hai
1. **Send jobs:** web app (Mail Center, aage Bill Mail) jo mails queue karta hai unhe aapke Thunderbird account/identity se bhejta hai (attachment ke saath).
2. **Match jobs:** Thunderbird ke Sent folders me purani mails dhoondh kar recipients (To/CC/BCC) ka suggestion deta hai (Bill Mail ke liye).
3. Har user ka apna token hota hai - aapki jobs sirf aapke Thunderbird ko milti hain.

## Install
Thunderbird -> Add-ons and Themes -> gear -> Debug Add-ons -> Load Temporary Add-on -> `manifest.json`.
(Temporary add-on Thunderbird restart par hat jata hai. Permanent install ke liye extension ko Mozilla/Thunderbird add-on portal par "self-distribution" ke liye sign karwana padta hai, phir signed `.xpi` install hota hai - exact steps portal ke developer docs me dekhein.)

## Connect (ek baar)
Web app -> Mail Center -> **Thunderbird setup** page se connection code copy karein -> extension Options me paste karke **Apply code & connect**.
Isse URL, username, token aur auto-send apne aap set ho jate hain. Safety web app me hai: mails sirf tab queue hoti hain jab aap Mail Center me confirm karke Send dabate ho (Test mode default ON).

## Notes
* Thunderbird 102+ chahiye. Extension har 1 minute me queue check karta hai (popup me **Sync** se turant).
* Extension me "Allow automatic Thunderbird send" OFF kar dene par jobs fail hongi ("Auto-send disabled").
* Attachment `compose.addAttachment` ko real `File` object ke roop me diya jata hai (v1.1.1 ka fix).
* Search Folders: Options me chunein kahan purani mails dhoondni hain; kuch na chuna to har account ka Sent folder.
* Naya token chahiye (leak ho gaya?) to web app me "Naya code banao" dabayein - purana turant band ho jata hai.

## CN Query + Party Code (v2.2.0) - ab isi extension me
Alag "CN Query" extension install ho to use remove kar do (dono chalne par CN numbers double handle honge).
* **CN Query:** mail me 12-13 digit CN / docket number underline ho jata hai. Click -> chhota CN Query, usme click -> poora CN Query tab (details, challan, invoice, freight, credit note, activity log). Selected number par right-click -> **CN Query**. CN details me Consignor / Consignee / Billing Party ka code bhi clickable hai.
* **Party Code:** mail me party code (hara underline) par click -> chhota popup, usme click -> poora Party Code tab. "Party Code: 12345" / "Customer Code" / "CCode" label se apne aap dhoondhta hai; bina label ke code ho to Options -> Party Code me regex pattern daalo. Code select (double-click) karke "Party Code" button bhi aata hai. ERP `customer.php` form ko POST karta hai (ERP session chahiye).
* **Toolbar popup:** upar Mail Bridge ka status, neeche CN / Party code type karke **CN Query** ya **Party Code** (Enter: 12-13 digit = CN, baaki = Party code).
* **Setup:** Options -> CN Query me API URL (`https://ratecorrect.netlify.app/api/cn/{cn}`) + Access key (Netlify `ACCESS_KEY`); Options -> Party Code me URL pehle se bhara hai.
* Mail ke andar links ke liye extension ab `persistent` background page use karta hai.

## v2.3.0 - CN aur Party code ko alag kaise pehchane
Manual CN 5-13 digit ho sakti hai aur party code bhi 5-6 digit hota hai, isliye sirf digits dekhkar farq nahi hota. Ab 3 tarike hain:
1. **Label se:** mail me `CN No / Docket / Manual CN / LR No: 12345` -> CN; `Party Code / Customer Code / CCode: 12345` -> Party. Table ke column header par bhi yahi chalta hai. 12-13 digit number pehle ki tarah apne aap CN.
2. **Select karke:** mail me kisi bhi number ko select (double-click) karo -> `CN ▸ | Party ▸` button aata hai, jo chaho dabao.
3. **Auto search:** toolbar popup me Enter (12-13 digit ko chhodkar), right-click -> "CN / Party (auto)", ya CN Query page ke upar "Auto" box: number CN aur Party dono me dhoondha jata hai aur jis me data mile wahi tab khulta hai (dono me mile to note aata hai).
Popup me result na mile to "Party code me dhoondho" / "CN me dhoondho" button aata hai.

## v2.4.0 - Bill Audit auto-reply (Gemini)
"bill audit" folder me Bill Audit team ki mail aate hi:
1. **Gemini mail padhta hai** (saare free Gemini text models; list roz auto-update hoti hai, naya model aaye to khud judta hai; ek model ki limit khatam to agle par switch).
2. Mail me jo CN NO hai, uska **CN Query** hota hai (weight / packets / unit type / rate / freight).
3. CN ke **Enter By** se pata chalta hai kisne CN feed kiya aur kis branch se (emp code -> directory, ya branch / PDA code). Booking wale + feed karne wala **TO** me; agar PDA / BA / BC / RP branch hai to uski **controlling branch** (branch_find.xlsx) ke booking wale TO me.
4. Bill audit bhejne wala aur original mail ke sabhi log **CC** me.
5. Reply aapki purani **Sent** replies ke style me (kam se kam 1 example built-in hai: A.A. Attar House wali reply).
Mode: **Draft** (default, Drafts me save), **Review window**, ya **Auto send**. Pehle Draft me check karo.
Setup: Options -> Bill Audit: Gemini key, folder naam, directory.xlsx + branch_find.xlsx upload, Save, ON.

### v2.4.1
Options -> Bill Audit me ab aapke saare mail accounts ke **folders ki list** aati hai (filter box ke saath). Jo folder(s) chahiye unhe tick karo - turant save ho jata hai. Koi folder tick na ho to purana fallback naam ("bill audit") use hota hai.

### v2.4.2 (bug fix: mail folder me thi par reply nahi bani)
* Pehle sirf ON karne ke **baad** aayi mails dekhi jaati thi - ON se pehle ki **unread** mail silently chhut jaati thi. Ab folder ki **unread** mails (pichle 7 din) hamesha process hoti hain; read mails sirf tab jab ON ke baad aayi hon.
* Mail skip hone par ab Options -> activity log me **wajah** likhi aati hai (sender match nahi hua, apni hi mail, hourly limit ...). Pehle chup-chaap skip hoti thi.
* "Allowed senders" ab `bill.audit`, `bill_audit`, `billaudit` sab pakadta hai (default: `audit`).
* "Check folder now" ab batata hai: kaun sa folder, kitni mails mili, kitni queue me gayi, kitni pehle se done / purani read.
* Purane Thunderbird (folderId support nahi) ke liye folder-object fallback; model list me `*-pro-latest` ab flash models ke baad aata hai.

### v2.4.3 (bug fix)
* "Incorrect argument types for messages.getFull" fix (purane Thunderbird versions).

### v2.4.4
* CN ab mail ki table ke "CN NO" column se padha jata hai (7 digit CN bhi). CN Query me data na mile to mail ki row se draft banti hai.
* Pehle "no CN" hui mails ek baar dobara try hoti hain.

## v2.5.0 - Bill Mail: To / CC purani mails se
Bill Generated Mail ab Thunderbird se bhejte waqt To / CC **aapki purani bill mails** ke hisaab se rakh sakta hai.
1. **Options -> "Bill Mail - purani mails se To / CC"** me wo folder tick karo jisme purani bill mails hain (jaise "BILL MAIL"). Tick karte hi save ho jata hai.
2. Web app -> Bill Generated Mail -> preview me **"Bhejte waqt Bill Mail folder ki purani 3-4 mails se To/CC lo"** (default ON). Sirf **asli Thunderbird send** me kaam karta hai - Test mode, SMTP aur baaki mails (TBB, FTL, Audit...) ke recipients kabhi nahi badalte.
3. Send ke waqt extension us folder me **us branch ki sabse nayi 4 mails** dhoondhta hai (subject ke Bill No. ke shuru ke digits = branch code, jaise `2605...`; kam mile to folder ki mails padhta hai) aur:
   * **To / CC wahi rakhta hai jo un mails me the** (naam waise hi, jaise `2601 Mayank DBP <...>`).
   * Jo address **kam se kam 2 mails me** tha wahi rakhta hai (Options me badal sakte ho; 1 = kisi bhi ek me ho to). Ek-do baar ka extra banda chhoot jata hai.
   * Koi address To me zyada aur CC me kam tha to To me, warna CC me. CC me wo address nahi jo To me hai.
   * Purani mails me common To nahi mila to sabse nayi mail ki list jaisi thi waisi.
4. Purani mail na mile (ya folder tick nahi) to web app ke recipients se bhejta hai - ya Options me **"Purani mail na mile to mail mat bhejo"** tick karo, tab row FAILED ho jayegi aur kuch nahi jayega.
5. **Test match** button (Options): branch code daalo -> dikhata hai kaun si purani mails mili aur To/CC kya banenge. **Kuch bhejta nahi.**
6. Kis source se bheji gayi, ye job ke result me jata hai (`recipients_source`: `old_mails` / `app`, aur kin mails se). Desktop notification me bhi.
Naye files: `bill-core.js` (matching logic), `bill-bg.js` (Thunderbird calls), `bill-options.js`. Tests: `tests/js/bill_core.test.js`, `tests/js/bill_bg.test.js`.
