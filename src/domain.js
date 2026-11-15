export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
export function hours(p) {
  if (!p.start || !p.end) return 0;
  const minutes = t => Number(t.slice(0,2))*60+Number(t.slice(3));
  let diff=minutes(p.end)-minutes(p.start);
  if(diff<0) diff+=1440;
  return diff/60;
}
export function validatePayment(p, employees) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||Number.isNaN(Date.parse(p.date))||new Date(p.date).toISOString().slice(0,10)!==p.date) throw new Error('Vyberte platné datum.');
  if(!employees.some(e=>e.id===p.employeeId)) throw new Error('Vyberte zaměstnance.');
  if(Boolean(p.start)!==Boolean(p.end)) throw new Error('Vyplňte oba časy, nebo je nechte prázdné.');
  if(p.start && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(p.start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(p.end)||p.start===p.end)) throw new Error('Zkontrolujte začátek a konec směny.');
  if(!['CZK','EUR','GOODS'].includes(p.type)) throw new Error('Vyberte způsob odměny.');
  if(p.type==='GOODS' ? !p.goods?.trim() : !(Number.isFinite(Number(p.amount))&&Number(p.amount)>0&&Number(p.amount)<=1e9&&Math.abs(Number(p.amount)*100-Math.round(Number(p.amount)*100))<0.0001)) throw new Error(p.type==='GOODS'?'Popište věcnou odměnu.':'Zadejte kladnou částku, nejvýše se dvěma desetinnými místy.');
  return {...p,amount:p.type==='GOODS'?null:Math.round(Number(p.amount)*100)/100,goods:p.type==='GOODS'?p.goods.trim():'',work:(p.work||'').trim()};
}
export function summarize(payments) {
  return payments.reduce((s,p)=>{if(p.type==='CZK'||p.type==='EUR')s[p.type]+=Math.round(p.amount*100);else s.goods++;s.hours+=hours(p);s.shifts++;return s;},{CZK:0,EUR:0,goods:0,hours:0,shifts:0});
}
export function csv(payments, employees) {
  const safe=v=>'"'+String(v??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
  return '\uFEFF'+[['Datum','Zaměstnanec','Od','Do','Práce','Částka','Měna','Věcná odměna'],...payments.map(p=>[p.date,employees.find(e=>e.id===p.employeeId)?.name||'',p.start,p.end,p.work,p.amount,p.type==='GOODS'?'':p.type,p.goods])].map(r=>r.map(safe).join(';')).join('\r\n');
}
