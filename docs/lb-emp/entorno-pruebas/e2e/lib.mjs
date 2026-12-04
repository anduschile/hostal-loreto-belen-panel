import { chromium } from "playwright-core";
import fs from "fs";
const env = Object.fromEntries(fs.readFileSync(".env.test.local","utf8").split("\n").filter(l=>l.includes("=")&&!l.startsWith("#")).map(l=>[l.slice(0,l.indexOf("=")),l.slice(l.indexOf("=")+1)]));
export const BASE="http://localhost:3100";
export const PASS=env.TEST_PASSWORD;
export async function abrir(){ return chromium.launch({executablePath:process.env.LB_BROWSER||"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true}); }
export async function login(browser,rol){
  const ctx=await browser.newContext({viewport:{width:1400,height:900},locale:"es-CL",timezoneId:"America/Punta_Arenas"});
  const page=await ctx.newPage();
  await page.goto(BASE+"/login");
  await page.fill("#email-address",`${rol}@prueba.invalid`);
  await page.fill('input[type=password]',PASS);
  await page.click('button[type=submit]');
  await page.waitForURL(u=>!u.pathname.startsWith("/login"),{timeout:60000});
  return {ctx,page};
}
export async function shot(page,name){ fs.mkdirSync("caps",{recursive:true}); await page.screenshot({path:`caps/${name}.png`,fullPage:false}); }
export const SB=env.NEXT_PUBLIC_SUPABASE_URL;
export async function rest(path){ const r=await fetch(`${SB}/rest/v1/${path}`,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`}}); if(!r.ok) throw new Error(path+" "+r.status+" "+await r.text()); return r.json(); }
export const res=[]; export function chk(ok,msg){ res.push({ok:!!ok,msg}); console.log((ok?"  OK  ":"  FALLO ")+msg); }
export async function resId(code){ return (await rest(`hostal_reservations?code=eq.${code}&select=id`))[0].id; }
