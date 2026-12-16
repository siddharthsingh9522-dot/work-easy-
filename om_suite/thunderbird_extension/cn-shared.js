/* OM Suite Mail Bridge - CN Query renderer (shared by the message popup, toolbar popup and the full CN Query page).
   Ported from NEXUS FREIGHT AUDIT AI (CN Query popup). No inline handlers: every clickable element carries data-act. */
var CNQ=(function(){
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>v===null||v===undefined?'—':'₹'+Number(v).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
function cnFd(v){return v?String(v).replace('T',' ').replace(/\.\d+$/,''):v}
const cnHead=cn=>`<div class="cnh"><b>CN ${esc(cn)}</b><span class="cnx" data-act="close">✕</span></div>`;
function cnMini(cn,d){
 let m=d.main,b=(d.billFreight||[])[0]||{},ok=/deliver/i.test(m.currentStatus||''),
 R=(k,v)=>`<div class="cnr"><span>${k}</span><b>${v==null||v===''?'—':esc(v)}</b></div>`;
 return cnHead(cn)+`<div class="cnc" data-act="full"><div style="margin-bottom:6px"><span class="pill ${ok?'ok':'warning'}">${esc(m.currentStatus||'—')}</span></div>`
 +R('CN Date',m.cnDate)+R('From',m.source)+R('To',m.destination)+R('Consignor',m.consignor)+R('Consignee',m.consignee)
 +R('Weight',(m.chargedWeight??'—')+' kg chg / '+(m.actualWeight??'—')+' act')+R('Pkg / Mode',(m.pkg??'—')+' • '+(m.freightMode||'—')+' • '+(m.bookingMode||'—'))
 +R('Branch',m.currentBranchName)+R('Bill',b.billNo?b.billNo+' • '+b.billDate+' • '+money(b.totalAmt):null)
 +'<div class="cnf">Poora CN Query kholne ke liye click karo ▸</div></div>';
}
const cnT=(h,rows)=>rows.length?`<div class="tablewrap"><table><thead><tr>${h.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr style="cursor:default">${r.map(c=>`<td>${esc(c??'—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p class="muted small">Koi record nahi.</p>';
function cnFullHtml(d){
 let m=d.main,dd=d.ddr||{},mr=d.mr||{},ad=d.adr||{},ch=d.challan||[],b=(d.billFreight||[])[0]||{},[eb,ed]=String(m.enterDateInfo||'').split(','),
 yc={YELLOW:'#ffe600',RED:'#ff8a8a',GREEN:'#8ee08e'}[String(m.damageTokenStatus||'').toUpperCase()]||'#e8e8e8',
 G=x=>`<div class="pk">${x}</div>`,V=v=>v==null||v===''?'—':esc(v),F=(l,v)=>`<div><label>${l}</label>${V(v)}</div>`,P=(l,a,c)=>`<div><label>${l}</label>${V(a)} &nbsp;<span class="muted">${V(c)}</span></div>`,
 B=(t,x)=>`<div class="pks"><div class="pkh">${t}</div><div class="pkb">${x}</div></div>`,h='';
 if(d.cnAiSummary&&d.cnAiSummary.summary)h+=`<div class="notice" style="margin-bottom:14px"><b>AI Summary:</b> ${esc(d.cnAiSummary.summary)}</div>`;
 h+=B('CN DETAILS',G(P('CN No / Date',m.cnNo,m.cnDate)+P('Manual No / Date',m.manualNo,m.manualDate)+F('Reason',m.reasonDesc)+P('Status / Date',m.cnStatusText,m.writeoffDate)+P('Gross / Net Value',m.grossValue,m.netValue)+P('Pkg / Qty',m.pkg,m.qty)+P('Actual / Chg Wt',m.actualWeight,m.chargedWeight)
  +F('Source Branch',m.source)+F('Consignor',m.consignor)+F('Last Location',m.lastLocation)+F('Lorry Type',m.lorryType)+F('Verified',m.verifyStatus)+F('Indent No',m.indentNo)
  +F('Destination Branch',m.destination)+F('Consignee',m.consignee)+F('Remarks',m.wrRemarks)+P('Enter By',eb,ed)+F('Extra Expense',m.extraExpense)+F('Remarks',m.remarks)+F('Xtra Material',m.xtraMaterial)
  +F('Billing Party',m.billingParty)+F('Billing Location',m.billingLocation)+P('Booking / Delivery',m.bookingMode,m.deliveryMode)+P('Freight Mode / Old CN',m.freightMode,m.oldCnNo))
  +'<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap"><button class="btnb" data-act="sub:inv">INVOICE DETAIL</button><button class="btnb" data-act="sub:fr">FREIGHT DETAILS</button><button class="btnb" data-act="sub:cr">CREDIT NOTE</button></div>');
 h+=B('CHALLAN DETAILS','<div class="dmg">'+G(`<div><label>DMG/SE Token</label><span style="background:${yc};padding:1px 6px">${V(m.damageToken)}</span></div>`+P('EDD / ETA',m.edd,m.eta)+F('Last Notice',mr.notice)+F('Current Branch',m.currentBranchName)+F('PP Box',m.ppBox))+'</div>'
  +cnT(['Challan No','Manual','Date / Time','Lorry No','Emp','Emp Name','Type','Source','Destination','Gate In','Time','Scan'],ch.map(c=>[c.challanNo,c.manualChallan,c.challanDate,c.lorryNo,c.enterBy,c.enterName,c.chType,c.chSourceCode+' · '+c.chSource,c.chDestCode+' · '+c.chDestination,cnFd(c.gateInDate),c.arrivalTime,c.scanStatus])));
 h+=B('ADDITIONAL DETAILS','<div class="pkt">DDR &amp; POD</div>'+G(F('DDR No',dd.outDdrNo)+F('POD Upload',m.podUpload)+F('ADR No',ad.adrNo)+F('MR No',mr.mrNo)+F('Bill No',b.billNo)+F('DDR Date',cnFd(dd.outDdrDate))+F('HO Receive',cnFd(m.podRecDate))+F('ADR Date',ad.adrDate)+F('MR Date',mr.mrDate)+F('Bill Date',b.billDate)+F('GIN No',dd.outGinNo)+F('ADR Destination',ad.adrDestination)+F('MR Amount',mr.mrAmount)+F('Bill Amount',b.totalAmt==null?null:money(b.totalAmt))+F('DDR Remark',dd.outDdrRemark)+F('Cheque Bounce MR No',mr.chqMrNoVal)+F('Cheque Bounce Date',mr.chqBounceDate)+F('FOC CN',mr.focCnNo)+F('Retail QR Payment',mr.rtlQrStatus))
  +'<div class="pkt">OTHER</div>'+G(F('Sticker BR',m.stickerBrVal)+F('Book Add',m.bookingAddress)+F('Coll Type',m.collType)+F('NOC No',m.nocNo)+F('Dly Add',m.dlyAddress)+F('Coll Amt',m.collAmt)));
 h+=B('ACTIVITY LOG','<div id="cnAct" class="muted small">Loading…</div>');
 h+=`<details style="margin-top:8px"><summary class="small muted" style="cursor:pointer">Raw JSON</summary><pre style="white-space:pre-wrap;font-size:11px;background:#f5f7fb;padding:10px;border-radius:8px;max-height:300px;overflow:auto">${esc(JSON.stringify(d,null,2))}</pre></details>`;
 return h;
}
const CN_FR=[['Rate Per Unit','cnRatePerKg'],['Rate Per Pkg','cnRatePerPkg'],['ST Charge','cnTCharges'],['Surcharge(%)','cnSurcharge'],['Hamali','cnHamali'],['Service Tax','cnSTax'],['F.O.V.(%)','cnFov'],['Collection Charges','cnCollectionCharges'],['Dtn/Special Del. Charges','cnDetentionCharges'],['ODA/Logistics Charges(%)','cnLogisticsCharges'],['Delivery Charges','cnDeliveryCharges'],['Octroi Charges','cnOctroiCharges'],['Octroi Serv Charges','cnOctroiServCharges'],['Demurage Charges','cnDemurageCharges'],['Other(COD)','cnCodOther']];
function cnUnitName(v){let k=String(v==null?'':v).trim();return {'1':'PACKET','2':'K/G','3':'FIX'}[k]||(k===''?null:k)}
function cnFreight(d,cn){
 let f=d.freight||{},n=v=>v==null?'—':Number(v).toFixed(2),R=(l,a,c)=>`<div class="frg"><span class="small muted">${l}</span><span class="fbx">${a}</span><span class="fbx">${c}</span></div>`,
 F=(l,v)=>`<div><label>${l}</label>${v==null?'—':esc(v)}</div>`;
 return `<div class="pk" style="margin-bottom:12px">${F('Total Weight (KG)',f.twgt)}${F('Total Package No',f.tpkgNo)}${F('CN No',cn)}${F('Unit Type',cnUnitName(f.cnRateUint))}</div><div class="frg small muted"><span></span><b>Rate</b><b>Amount</b></div>`
 +CN_FR.filter(([l,k])=>f[k]!=null||f[k+'A']!=null).map(([l,k])=>R(l,n(f[k]),n(f[k+'A']))).join('')
 +R('Amount',n(f.cnTotal),'')+R('SGST Rate(%)',n(f.cnSgstRate),n(f.cnSgstRateA))+R('CGST Rate(%)',n(f.cnCgstRate),n(f.cnCgstRateA))+R('IGST Rate(%)',n(f.cnIgstRate),n(f.cnIgstRateA))
 +R('Total Amount',n(f.cnTotalTotal),'')+`<div class="pk" style="margin-top:10px">${F('Manual MR No',f.cnManualMrNo)}</div>`;
}
function sub(k,d,cn){
 let t,h;
 if(k==='inv'){t='Invoice Detail';h=cnT(['Invoice No','Invoice Date','E-way Bill','Pkg','Qty','L×W×H','Charged Wt'],(d.invoice||[]).map(i=>[i.cnInvoiceNo,cnFd(i.cnInvoiceDate),i.ewayBillNo,i.cnPkg,i.cnQty,i.cnLength+'×'+i.cnWidth+'×'+i.cnHeight+' '+(i.cftUnit||''),i.cnChargeWt]))}
 else if(k==='cr'){t='Credit Note';let a=d.creditNote||[];h=a.length?cnT(Object.keys(a[0]),a.map(x=>Object.values(x))):'<p class="muted small">Koi credit note nahi.</p>'}
 else{t='Freight Details';h=cnFreight(d,cn)}
 return {t:t+' – '+cn,h};
}

const err=(cn,msg,code)=>cnHead(cn)+`<div class="cnb"><div style="color:#b42335;font-weight:700">CN fetch nahi hua (${esc(msg||'unknown error')})</div><p class="small muted">${code===401?'Options → CN Query me sahi Access key daalo (Netlify ACCESS_KEY).':'Options → CN Query me API URL / Access key check karo, aur internet / VPN chalu hai ya nahi dekho.'}</p><div style="display:flex;gap:6px"><button class="btnb" data-act="retry">Retry</button><button class="btnb" data-act="opts">Options kholo</button></div></div>`;
const loading=cn=>cnHead(cn)+'<div class="cnb muted small">CN query load ho raha hai…</div>';
return {esc,money,fd:cnFd,head:cnHead,mini:cnMini,full:cnFullHtml,sub,table:cnT,unitName:cnUnitName,err,loading};
})();
