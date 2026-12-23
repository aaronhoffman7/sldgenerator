// Hourly solar output without an internet connection.
// Uses the typical-year weather PVWatts itself uses, saved for the towns in data/weather.js, and follows the same steps as PVWatts:
// sun position → light on the panel (Perez sky model) → glass reflection → panel temperature → DC → inverter → AC.
// No page access here, so it can be tested on its own.

const _rad=d=>d*Math.PI/180;
// Perez 1990 sky model coefficients, by sky clearness (the set used in pvlib and SAM)
const PEREZ=[
  [1.065,-0.008,0.588,-0.062,-0.060,0.072,-0.022],
  [1.230,0.130,0.683,-0.151,-0.019,0.066,-0.029],
  [1.500,0.330,0.487,-0.221,0.055,-0.064,-0.026],
  [1.950,0.568,0.187,-0.295,0.109,-0.152,-0.014],
  [2.800,0.873,-0.392,-0.362,0.226,-0.462,0.001],
  [4.500,1.132,-1.237,-0.412,0.288,-0.823,0.056],
  [6.200,1.060,-1.600,-0.359,0.264,-1.127,0.131],
  [Infinity,0.678,-0.327,-0.250,0.156,-1.377,0.251]];

// Share of light that gets through the cover glass, relative to light hitting straight on
function glassPass(cosAoi){
  if(cosAoi<=0) return 0;
  const n=1.3, r0=((n-1)/(n+1))**2, a=Math.acos(Math.min(1,cosAoi)); // anti-reflective glass
  if(a<1e-4) return 1;
  const b=Math.asin(Math.sin(a)/n), s=(Math.sin(b-a)/Math.sin(b+a))**2, p=(Math.tan(b-a)/Math.tan(b+a))**2;
  return (1-(s+p)/2)/(1-r0);
}

// Sun position at solar-declination accuracy of about 0.1°. day = 0–364, hour = local standard time.
function sunAt(day,hour,lat,lon,tz){
  const g=2*Math.PI/365*(day+(hour-12)/24);
  const eot=229.18*(0.000075+0.001868*Math.cos(g)-0.032077*Math.sin(g)-0.014615*Math.cos(2*g)-0.040849*Math.sin(2*g));
  const dec=0.006918-0.399912*Math.cos(g)+0.070257*Math.sin(g)-0.006758*Math.cos(2*g)+0.000907*Math.sin(2*g)-0.002697*Math.cos(3*g)+0.00148*Math.sin(3*g);
  const ha=_rad((hour*60+eot+4*(lon-15*tz))/4-180), L=_rad(lat);
  const cosZ=Math.sin(L)*Math.sin(dec)+Math.cos(L)*Math.cos(dec)*Math.cos(ha);
  // Components toward south, west and up
  return {cosZ,south:Math.sin(L)*Math.cos(dec)*Math.cos(ha)-Math.cos(L)*Math.sin(dec),west:Math.cos(dec)*Math.sin(ha)};
}

// w: {lat,lon,tz,dn[],df[],ta[],ws[]}; o: {kwDc,dcAc,losses %,tilt,azimuth,roof} → hourly AC kW
function solarFromWeather(w,o){
  const out=new Float32Array(8760), T=_rad(o.tilt), Z=_rad(o.azimuth-180);
  const nS=Math.sin(T)*Math.cos(Z), nW=Math.sin(T)*Math.sin(Z), nU=Math.cos(T);
  const acMax=o.kwDc/o.dcAc, eff=0.96, dcMax=acMax/eff, keep=1-o.losses/100;
  const skyPass=glassPass(Math.cos(_rad(59.7-0.1388*o.tilt+0.001497*o.tilt**2))), gndPass=o.tilt>0?glassPass(Math.cos(_rad(90-0.5788*o.tilt+0.002693*o.tilt**2))):0;
  for(let h=0;h<8760;h++){
    const dn=w.dn[h], df=w.df[h]; if(dn+df<=0) continue;
    const day=Math.floor(h/24), s=sunAt(day,h%24+0.5,w.lat,w.lon,w.tz);
    const cosZ=s.cosZ, up=Math.max(cosZ,0), cosA=Math.max(0,s.south*nS+s.west*nW+cosZ*nU);
    let iso=df,circ=0,hor=0;
    if(cosZ>0.0175){
      const z=Math.acos(Math.min(1,cosZ)), k=1.041*z**3, e=((df+dn)/Math.max(df,0.1)+k)/(1+k);
      const am=1/(cosZ+0.15*(93.9-z*180/Math.PI)**-1.253), D=df*am/1367;
      const c=PEREZ.find(r=>e<r[0]), F1=Math.max(0,c[1]+D*c[2]+z*c[3]), F2=c[4]+D*c[5]+z*c[6];
      iso=df*(1-F1); circ=df*F1*cosA/Math.max(cosZ,0.0872); hor=df*F2*Math.sin(T);
    }
    const beam=(cosZ>0?dn*cosA:0)+circ, sky=Math.max(0,iso*(1+Math.cos(T))/2+hor), gnd=0.2*(dn*up+df)*(1-Math.cos(T))/2;
    const poa=beam+sky+gnd, use=beam*glassPass(cosA)+sky*skyPass+gnd*gndPass;
    const cell=w.ta[h]+poa/(o.roof?SOLAR_COOL.roof:SOLAR_COOL.rack).reduce((x,u,i)=>x+u*(i?w.ws[h]:1),0);
    const dc=use/1000*o.kwDc*(1-0.0037*(cell-25))*keep;
    if(!(dc>0)) continue;
    const x=dc/dcMax, ac=dc*eff/0.9637*(-0.0162*x-0.0059/x+0.9858);
    out[h]=Math.max(0,Math.min(acMax,ac));
  }
  return out;
}
const SOLAR_COOL={roof:[21.2,7.1],rack:[24.5,8]}; // heat loss, W/m² per °C: [still air, per m/s of wind]. Roof is fitted to PVWatts panel temperatures; open rack is an estimate.

// One saved town: base64 of 8760×4 bytes (direct light ÷4, diffuse ÷3, (°C+40)×2.5, wind m/s ×12)
function unpackWeather(t){
  const s=atob(t.d), n=8760, w={name:t.n,lat:t.lat,lon:t.lon,tz:t.tz,dn:new Float32Array(n),df:new Float32Array(n),ta:new Float32Array(n),ws:new Float32Array(n)};
  for(let i=0;i<n;i++){ w.dn[i]=s.charCodeAt(i)*4; w.df[i]=s.charCodeAt(n+i)*3; w.ta[i]=s.charCodeAt(2*n+i)/2.5-40; w.ws[i]=s.charCodeAt(3*n+i)/12; }
  return w;
}
const milesBetween=(la1,lo1,la2,lo2)=>{ const h=Math.sin(_rad(la2-la1)/2)**2+Math.cos(_rad(la1))*Math.cos(_rad(la2))*Math.sin(_rad(lo2-lo1)/2)**2; return 7918*Math.asin(Math.sqrt(h)); };
