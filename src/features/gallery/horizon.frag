#version 300 es
precision highp float;
uniform vec2 size;
uniform float time, proximity, travel, radius, center;
out vec4 outputColor;

float ease(float p) { return smoothstep(0.,1.,p); }
float sq(float x) { return x*x; }
float hash(vec2 p) {
  vec3 v=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
float noise(vec2 p) {
  vec2 a=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),
    mix(hash(a+vec2(0,1)),hash(a+1.),f.x),f.y);
}
float haze(float x,float y) {
  vec2 p=vec2(x,y);
  return .49*noise(p)+.28*noise(p*2.3)+.14*noise(p*5.)+.09*noise(p*12.);
}
float disk(float r,float angle,float t) {
  if(r<1.24||r>8.5) return 0.;
  float a=angle*.159155+1.25*log(r)+.33*t/pow(r,1.43);
  float v=.46*log(r/1.24);
  float u=v*21.+1.1*noise(vec2(a*8.,v*20.))+.19*noise(vec2(a*32.,v*53.));
  float n=.41*noise(vec2(a*4.,u))+.29*noise(vec2(a*16.,u*3.))+
    .15*noise(vec2(a*32.,u*8.))+.1*noise(vec2(a*64.,u*17.))+.05*noise(vec2(a*128.,u*34.));
  return (.07+pow(n,3.7)*9.)*ease((r-1.24)/.28)*ease((8.5-r)/4.)*
    pow(1.73/r,1.45)*(1.+.36*sin(29.*r+.65*sin(2.*angle+t)));
}
float ramp(float a,float b) { return smoothstep(a,b,time); }
float pulse(float a, float w) { return exp(-sq((time-a)/w)); }
float rays(vec2 p,float count,float speed,float stretch) {
  vec2 q=vec2((atan(p.y,p.x)/6.2831853+.5)*count,log(length(p)+.01)*3.-speed);
  float id=floor(q.x);
  q.y+=hash(vec2(id,4.))*100.;
  float seed=hash(floor(q));
  vec2 delta=fract(q)-.5;
  delta.x+=.6*(seed-.5);
  return exp(-sq(delta.x*14.)-sq(delta.y*stretch))*smoothstep(.43,1.,seed);
}
vec3 redHot(float a) {
  return vec3(1.35,.19,.035)*(1.-exp(-a)) + vec3(.26,.92,.84)*(1.-exp(-.115*a*a));
}
vec3 stars(vec2 point){
  vec3 result=vec3(0);
  for(int i=0;i<3;i++){
    vec2 g=point*(6.+float(i)*7.);
    float seed=hash(floor(g));
    vec2 d=fract(g)-.15-.68*vec2(hash(floor(g)+5.),hash(floor(g)-3.));
    float lum=smoothstep(.88,1.,seed)*exp(-dot(d,d)*(320.-float(i)*78.));
    result+=mix(vec3(.48,.73,1.),vec3(1.,.69,.47),hash(floor(g)*3.))*lum;
  }
  return result;
}
void main() {
  vec2 uv=vec2(gl_FragCoord.x/size.x,1.-gl_FragCoord.y/size.y);
  float t=time+1.37*ramp(.20,1.53)+1.795*travel;
  float dt=(t-1.795*travel+.45*(1.-exp(-travel*5.38)))*.73;
  float rush=ease(travel/.73), wind=ease(travel/.55);
  float roll=.105+.043*cos(.96*time)-.095*proximity+1.62*(1.-ramp(.28,1.46));
  float tilt=.109+.025*sin(time*1.5)+proximity*.052+.865*(1.-ramp(.52,1.42));
  float zoom=(.34+.66*ramp(.41,1.43)+.48*pulse(1.03,.20))*exp(2.08*rush);
  float axis=mix(.5,mix(center,.475,ease(travel/.58)),ramp(.42,1.42));
  vec2 screen=(uv-vec2(.5,axis))*size/(radius*(87.+5.*sin(.8*time)+10.*proximity));
  vec2 point=mat2(cos(roll),-sin(roll),sin(roll),cos(roll))*screen/zoom;
  float x=point.x,y=point.y;
  float n=haze(x*.74-t*.37+4.,y*2.85+5.+t*.075);
  float smoke=haze(x*1.18+11.-t*.4,y*7.6+.65*n);
  float line=noise(vec2(x*1.9-t*1.4,y*66.));
  float warp=ease((length(point)-.96)/1.39)*(1.-.79*wind);
  x+=warp*((n-.5)*1.5+(smoke-.5)*.88+(line-.5)*.34);
  y+=warp*(.15*(n-.5)+.026*(line-.5));
  float r=length(vec2(x,y))+.00001,z=y/tilt;
  float projected=length(vec2(x,z)),ang=atan(z,x);
  float bent=projected*(1.-.97/(r*r));
  float back=y<0.?disk(bent,ang,dt)*ease(-y*15.):.44*disk(bent*2.85+1.06,-ang,dt);
  back*=ease((r-1.)/.035);
  float front=disk(projected,ang,dt)*(1.-ease(-y*15.));
  float gap=abs(r-1.+.036*(smoke-.5));
  float ring=1.21*exp(-gap*123.)+.3*exp(-gap*23.)+.054*exp(-gap*6.);
  float v=(back*1.12+front*1.34)*(1.-.64*x/r)+ring*(1.06+.88*sin(atan(y,x)*2.+dt))+
    .07*exp(-gap*3.8)+.1*exp(-abs(y)*4.1-abs(x)*.41)+.08*exp(-abs(y)*38.-abs(x)*.9);
  float strand=haze(x*.53-dt*1.65,y*21.+smoke*.86);
  float ink=clamp((1.4-r)*8.+1.3,0.,1.)+2.85*exp(-x*x*.15-y*y*2.18)+1.92*exp(-sq(x+1.3)*.2-sq(y+.82)*4.);
  float body=ease(ink+(n-.58)*1.88+(smoke-.57)*1.46+(strand-.53)*.43-.42);
  float spark=exp(-sq(y-.39)*21.-sq(x-1.32)*.42)+.46*exp(-sq(y+.61)*180.-sq(x+.34)*.21);
  v+=spark*(.54+3.6*pow(strand,3.))*ease((r-.79)/.52);
  v*=(1.+.84*wind+.42*proximity)*.58*(1.-.86*wind);
  body=max(max(body,wind*.98),max(ease(v*2.55)*.97,(1.-ease((r-1.51)/1.19))*.83));
  v*=(.08+.92*body)*(1.-ease((rush-.35)/.58)*ease((1.03-r)/.17));
  float cloud=haze(uv.x*4.,uv.y*6.);
  float sky=ease((uv.y-.05)*1.56+.12*(cloud-.5)+.08*(uv.x-.5));
  float grain=((hash(gl_FragCoord.xy)-.5)*19.+(hash(gl_FragCoord.xy+floor(t*6.))-.5)*6.+15.*(cloud-.5))*(1.-body*.7);
  vec3 film=mix(vec3(105,145,179),vec3(224,174,170),sky);
  film.r+=64.*exp(-sq(y-.65)*3.-sq(x-1.2)*.33);
  film*=1.-.29*(sq(uv.x-.51)+sq(uv.y-.48));
  float glow=1.-exp(-v*2.24);
  vec3 light=vec3(glow*249.,222.*(1.-exp(-v*v*.13)),29.*glow+167.*(1.-exp(-v*v*.068)));
  if(time>=1.64) {
    outputColor=vec4((mix(film,vec3(10,10,15),body)+grain+light)/255.,1.);
    return;
  }
  float burst=pulse(1.00,.145);
  float opening=ramp(.16,.53);
  float dist=length(screen)+.0001;
  float angle=atan(screen.y,screen.x);
  float outer=smoothstep(zoom-.009,zoom+.005,dist);
  float ignite=ramp(.42,.92);
  float lightUp=ramp(.94,1.64);
  vec3 atmosphere=vec3(.016,.022,.043)+vec3(.08,.085,.17)*exp(-dist*.36);
  vec3 night=atmosphere+stars(screen*(1.+.14/(dist*dist+.06)))*(.85-.5*burst);
  vec3 special=vec3(0);
  {
    float flight=ramp(.18,1.28);
    float bend=.7/(dist+.4)-flight*1.42;
    vec2 warped=mat2(cos(bend),sin(bend),-sin(bend),cos(bend))*screen;
    float trail=rays(warped,330.,flight*7.,3.7)+.57*rays(warped,810.,flight*9.,6.);
    float lane=pow(noise(vec2((angle-bend)*45.,2.)),3.);
    float wave=exp(-sq((dist-1.-flight*3.)*.84));
    special=mix(vec3(.36,.64,1.1),vec3(1.5,.42,.13),.5+.5*sin(angle*2.-flight*5.))*
       (trail*(1.3+3.*wave)+lane*(.25+wave*.7))*smoothstep(.8,2.,r);
    special*=1.-ramp(.91,1.39);
  }
  vec3 background=mix(night,(film+grain)/255.,lightUp);
  float black=mix(1.-outer,body,ignite);
  vec3 base=mix(background,vec3(10.,10.,15.)/255.,black);
  vec3 radiance=mix(redHot(v*1.45),light/255.,lightUp)*ignite;
  vec3 color=base+radiance+special+redHot(ring*1.2)*(1.-ignite)*opening;
  color+=vec3(.41,.12,.056)*exp(-abs(dist-zoom)*2.8)*burst;
  outputColor=vec4(color,1.);
}
