// Supabase FALSO (solo local) para verificar LB-36 de extremo a extremo sin tocar ningún proyecto real. Datos ficticios.
import http from "node:http";
const PORT = Number(process.env.PORT || 54399);
const state = {
  role: "recepcion",
  failNextPatch: false,
  hooks: {},
  rooms: [
    [1,"Hab 101","Doble","disponible",2],[2,"Hab 102","Doble","disponible",2],[3,"Hab 103","Triple","disponible",3],[4,"Hab 104","Cuádruple","disponible",4],
    [5,"Hab 105","Single","disponible",1],[6,"Hab 106","Doble","mantenimiento",2],[7,"Hab 107","Doble","fuera_servicio",2],[8,"Hab 108","Doble","archivada",2],[9,"Hab 109","Triple","disponible",3],
  ].map(([id,name,room_type,status,cap])=>({id,code:String(100+id),name,room_type,annex:null,floor:1,status,capacity_adults:cap,capacity_children:0,default_rate:40000,currency:"CLP",notes:null,sort_order:id,created_at:"2026-01-01",updated_at:"2026-01-01"})),
  guests: [[1,"Pedro Ficticio"],[2,"Ana Prueba"],[3,"Luis Demo"],[4,"Grupo Obra Demo"],[5,"Canal Booking"],[6,"Rosa Demo"],[7,"Carlos Demo"]].map(([id,full_name])=>({id,full_name})),
  res: [
    [101,1,1,"2026-12-08","2026-12-11","confirmed",2,"web","INTERNAL",120000,"Minera Ficticia"],
    [102,2,2,"2026-12-09","2026-12-12","confirmed",1,"web","INTERNAL",90000,null],
    [103,3,3,"2026-12-07","2026-12-10","checked_in",2,"web","INTERNAL",110000,null],
    [104,4,4,"2026-12-08","2026-12-13","confirmed",3,"web","INTERNAL",300000,"Minera Ficticia"],
    [105,5,5,"2026-12-09","2026-12-11","blocked",1,"ical:booking","INTERNAL",0,null],
    [106,3,6,"2026-12-10","2026-12-12","confirmed",1,"web","INTERNAL",80000,null],
    [107,5,7,"2026-12-12","2026-12-13","pending",1,"web","INTERNAL",40000,null],
  ].map(([id,room_id,guest_id,check_in,check_out,status,adults,source,fulfillment_type,total_price,co])=>({id,code:"R"+id,room_id,guest_id,company_id:co?5:null,check_in,check_out,status,adults,children:0,source,fulfillment_type,total_price,notes:"Nota original "+id,company_name_snapshot:co,companions_json:null,billing_type:null,invoice_status:"pending",external_lodging_name:null,hold_expires_at:null})),
};
const log = [];
const CORS={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*","access-control-expose-headers":"*"};
const json = (res, code, body, extra={}) => { res.writeHead(code, { "content-type": "application/json", ...CORS, ...extra }); res.end(JSON.stringify(body)); };
function cmp(a,b){ if(a==null) return -1; return a<b?-1:a>b?1:0; }
function match(row, key, val){
  const v = row[key];
  const [op, ...rest] = val.split("."); const arg = rest.join(".");
  const eqv = (x)=> String(x)===String(v);
  switch(op){
    case "eq": return eqv(arg); case "neq": return !eqv(arg);
    case "lt": return v!=null && String(v) < arg; case "gt": return v!=null && String(v) > arg;
    case "lte": return v!=null && String(v) <= arg; case "gte": return v!=null && String(v) >= arg;
    case "is": return arg==="null" ? v==null : String(v)===arg;
    case "in": return arg.slice(1,-1).split(",").map(s=>s.replace(/^"|"$/g,"")).includes(String(v));
    case "not": { const [op2, ...r2]=rest; if(op2==="in") return !arg.slice(op2.length+1).slice(1,-1).split(",").includes(String(v)); if(op2==="is") return !(r2.join(".")==="null"? v==null : String(v)===r2.join(".")); return true; }
    default: return true;
  }
}
const server = http.createServer(async (req,res)=>{
  if (req.method==="OPTIONS") { res.writeHead(204, CORS); return res.end(); }
  const url = new URL(req.url, "http://x");
  let raw=""; for await (const c of req) raw+=c;
  const body = raw ? JSON.parse(raw) : null;
  const p = url.pathname;
  if (p==="/__control") { Object.assign(state, body||{}); if (body?.hook) state.hooks[body.hook]=true; return json(res,200,{ok:true,role:state.role}); }
  if (p==="/__state") return json(res,200,{res:state.res,log});
  if (p==="/auth/v1/user") return json(res,200,{id:"11111111-aaaa-bbbb-cccc-222222222222",aud:"authenticated",role:"authenticated",email:"recepcion@ficticio.test",app_metadata:{},user_metadata:{},created_at:"2026-01-01"});
  if (p.startsWith("/rest/v1/")) {
    const table = p.slice(9);
    let rows;
    if (table==="hostal_users") rows=[{id:1,role:state.role,full_name:"Recepción Ficticia",is_active:true,supabase_user_id:"11111111-aaaa-bbbb-cccc-222222222222"}];
    else if (table==="hostal_rooms") rows=state.rooms;
    else if (table==="hostal_guests") rows=state.guests;
    else if (table==="hostal_reservations") rows=state.res;
    else rows=[];
    const filters=[...url.searchParams].filter(([k])=>!["select","order","limit","offset","columns"].includes(k));
    let out = rows.filter(r=>filters.every(([k,v])=>match(r,k,v)));
    const order=url.searchParams.get("order");
    if(order){ const parts=order.split(",").map(s=>s.split(".")); out=[...out].sort((a,b)=>{ for(const [c,d] of parts){ const r=cmp(a[c],b[c]); if(r) return d==="desc"?-r:r; } return 0; }); }
    if (req.method==="GET"||req.method==="HEAD") {
      const off=Number(url.searchParams.get("offset")||0), lim=url.searchParams.get("limit");
      let page = lim? out.slice(off, off+Number(lim)) : out.slice(off);
      if (table==="hostal_reservations") page = page.map(r=>({...r, hostal_guests:{full_name:state.guests.find(g=>g.id===r.guest_id)?.full_name}, hostal_companies: r.company_id?{name:"Minera Ficticia"}:null}));
      if ((req.headers.accept||"").includes("vnd.pgrst.object")) { if(page.length!==1) return json(res,406,{code:"PGRST116",message:"JSON object requested, multiple (or no) rows returned"}); return json(res,200,page[0]); }
      return json(res,200,page,{"content-range":`0-${Math.max(0,page.length-1)}/*`});
    }
    if (req.method==="PATCH" && table==="hostal_reservations") {
      log.push({patch:body, filters:Object.fromEntries(filters)});
      if (state.failNextPatch) { state.failNextPatch=false; return json(res,500,{message:"fallo simulado"}); }
      if (state.hooks.beforePatchInsertConflict) { delete state.hooks.beforePatchInsertConflict; /* otra recepcionista toma 102 el 10-13 justo antes */ state.res.push({...state.res[0],id:900,code:"R900",room_id:state.hookRoom||2,check_in:"2026-12-11",check_out:"2026-12-12",status:"confirmed"}); }
      for (const r of out) Object.assign(r, body);
      return json(res,200,out);
    }
    return json(res,200,[]);
  }
  json(res,404,{message:"no existe en el falso"});
});
server.listen(PORT, ()=>console.log("fake supabase on",PORT));
