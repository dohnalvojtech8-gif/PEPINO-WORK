import {createClient} from '@supabase/supabase-js';
export const supabase=createClient('https://gitecvbqmstbmwgnxisk.supabase.co','sb_publishable_wxMw8d_jukeWUQJojTi3YQ_UcCo7-gp');
export const loginEmail=username=>username.trim().toLowerCase()+'@pepino-work.invalid';
export async function signIn(username,password){const {data,error}=await supabase.auth.signInWithPassword({email:loginEmail(username),password});if(error)throw new Error('Nesprávné přihlašovací jméno nebo heslo.');return data.user;}
export async function getIdentity(){const {data:{user},error}=await supabase.auth.getUser();if(error||!user)return null;const result=await supabase.from('profiles').select('*').eq('id',user.id).single();if(result.error)throw new Error('Profil se nepodařilo načíst. Zkuste přihlášení znovu.');return result.data;}
const profile=p=>({id:p.id,name:p.name,username:p.username,role:p.job_title,color:p.color});
const payment=p=>({id:p.id,date:p.date,employeeId:p.employee_id,start:p.start_time?.slice(0,5)||'',end:p.end_time?.slice(0,5)||'',work:p.work,type:p.type,amount:p.amount===null?null:Number(p.amount),goods:p.goods});
const toPayment=p=>({id:p.id,date:p.date,employee_id:p.employeeId,start_time:p.start||null,end_time:p.end||null,work:p.work,type:p.type,amount:p.amount,goods:p.goods});
async function allRows(table){let result=[];for(let start=0;;start+=500){const r=await supabase.from(table).select('*').order('id').range(start,start+499);if(r.error)throw new Error('Data se nepodařilo načíst. Zkontrolujte připojení.');result.push(...r.data);if(r.data.length<500)break;}return result;}
export async function loadData(identity){const [profiles,payments]=await Promise.all([allRows('profiles'),allRows('payments')]);return {employees:profiles.filter(p=>p.account_role==='employee').map(profile),payments:payments.map(payment)};}
async function admin(action,record){const {data,error}=await supabase.functions.invoke('pepino-admin',{body:{action,...record}});if(error){let message='Změnu se nepodařilo uložit.';try{message=(await error.context.json()).error||message;}catch{}throw new Error(message);}if(data.error)throw new Error(data.error);return data;}
export async function saveChanges(before,next){
 const added=next.employees.find(e=>!before.employees.some(x=>x.id===e.id));
 if(added){await admin('create-employee',added);return;}
 const changed=next.employees.find(e=>{const old=before.employees.find(x=>x.id===e.id);return old&&JSON.stringify(old)!==JSON.stringify(e);});
 if(changed){await admin('update-employee',changed);return;}
 const p=next.payments.find(p=>!before.payments.some(x=>x.id===p.id));
 if(p){const r=await supabase.from('payments').insert(toPayment(p)).select('id').single();if(r.error)throw new Error('Výplatu nelze uložit: '+r.error.message);return;}
 const changedPayment=next.payments.find(p=>JSON.stringify(before.payments.find(x=>x.id===p.id))!==JSON.stringify(p));
 if(changedPayment){const r=await supabase.from('payments').update(toPayment(changedPayment)).eq('id',changedPayment.id).select('id').single();if(r.error)throw new Error('Změny výplaty nelze uložit.');return;}
 const removed=before.payments.find(p=>!next.payments.some(x=>x.id===p.id));if(removed){const r=await supabase.from('payments').delete().eq('id',removed.id).select('id').single();if(r.error)throw new Error('Výplatu nelze smazat.');}
}
export async function changePassword(currentPassword,password,username){
 const {error:verify}=await supabase.auth.signInWithPassword({email:loginEmail(username),password:currentPassword});if(verify)throw new Error('Současné heslo není správné.');
 const {error}=await supabase.auth.updateUser({password});if(error)throw new Error('Heslo se nepodařilo změnit. Použijte alespoň 6 znaků.');
}
