import numpy as np
from scipy import ndimage as ndi
from PIL import Image, ImageDraw
N=32
yy,xx=np.mgrid[0:N,0:N].astype(float)
cx=cy=(N-1)/2
def rrect(m,r):
    x0,x1=m,N-1-m
    dx=np.maximum(np.maximum(x0+r-xx,xx-(x1-r)),0); dy=np.maximum(np.maximum(x0+r-yy,yy-(x1-r)),0)
    return ((np.hypot(dx,dy)<=r)&(xx>=x0)&(xx<=x1)&(yy>=x0)&(yy<=x1))
def disc(r): return np.hypot(xx-cx,yy-cy)<=r
def ring(a,b): d=np.hypot(xx-cx,yy-cy); return (d>=a)&(d<=b)
def mk(alpha,rgb): 
    img=np.zeros((N,N,4)); img[...,3]=alpha
    img[...,:3]=rgb; return img
icons={}
# ChatGPT-like: black rounded square, white ring knot
a=rrect(4,6).astype(float); c=np.zeros((N,N,3))+0.04; c[ring(4,8)]=1.0
icons['black block + white knot']=mk(a,c)
# OBS-like: dark disc with white arcs
a=disc(14).astype(float); c=np.zeros((N,N,3))+0.10
ang=np.arctan2(yy-cy,xx-cx); arcs=ring(5,8)&((np.sin(3*ang)>0.2)); c[arcs]=1.0
icons['dark disc + white arcs']=mk(a,c)
# Discord-like: blurple block, white face
a=rrect(4,6).astype(float); c=np.zeros((N,N,3)); c[...]=(0.35,0.40,0.95)
face=((xx-cx)/7)**2+((yy-cy)/5.5)**2<=1; c[face]=1.0
eyes=(np.hypot(xx-12.5,yy-15.5)<=1.8)|(np.hypot(xx-19.5,yy-15.5)<=1.8); c[eyes]=(0.35,0.40,0.95)
icons['colour block + white face']=mk(a,c)
# glyphs on transparent
g=ring(7,11).astype(float)
icons['white glyph']=mk(g,np.ones((N,N,3)))
icons['black glyph']=mk(g,np.zeros((N,N,3))+0.05)
icons['grey glyph']=mk(g,np.zeros((N,N,3))+0.5)
sq=np.zeros((N,N)); col=np.zeros((N,N,3))
for (x,y,cc) in [(5,5,(0.9,0.2,0.3)),(17,5,(0.2,0.7,0.3)),(5,17,(0.2,0.5,0.95)),(17,17,(0.97,0.75,0.1))]:
    sq[y:y+10,x:x+10]=1; col[y:y+10,x:x+10]=cc
icons['colour glyph (slack)']=mk(sq,col)


# squircle with big radius and transparent margin, tiny knot (what a real app icon looks like)
a=rrect(5,8).astype(float); c=np.zeros((N,N,3))+0.05; c[ring(2,5)]=1.0
icons['squircle, small knot']=mk(a,c)
cross=((np.abs(xx-cx)<=2.5)|(np.abs(yy-cy)<=2.5))&(np.hypot(xx-cx,yy-cy)<=12)
icons['black cross glyph']=mk(cross.astype(float),np.zeros((N,N,3))+0.05)
a=rrect(5,7).astype(float); c=np.zeros((N,N,3))+0.5; c[ring(3,6)]=0.15
icons['mid-grey block']=mk(a,c)

bars={'white':(0.97,)*3,'light grey':(0.80,)*3,'light blue':(0.70,0.80,0.92),'mid grey':(0.5,)*3,
      'dark teal':(0.10,0.20,0.25),'dark':(0.15,)*3,'black':(0.0,)*3}
def lin(c): c=np.asarray(c,float); return np.where(c<=0.04045,c/12.92,((c+0.055)/1.055)**2.4)
def Y(c): l=lin(c); return l@np.array([0.2126,0.7152,0.0722])
def cr(a,b): ya,yb=Y(a),Y(b); return (np.maximum(ya,yb)+0.05)/(np.minimum(ya,yb)+0.05)
luma=lambda c:c@np.array([0.299,0.587,0.114])
def over(img,bg):  # straight-alpha img over bg colour -> rgb
    a=img[...,3:4]; return img[...,:3]*a+np.asarray(bg)*(1-a)

def fgcolor(bar):
    yb=Y(bar); return (1.0,)*3 if cr((1,1,1),bar)>=cr((0,0,0),bar) else (0.0,)*3
pts=[(x,y) for y in (6,16,26) for x in (6,16,26)]
def classify(img):
    cov=[(y,x) for (x,y) in pts if img[y,x,3]>0.5]
    centre=img[16,16,3]>0.5
    chroma=max([img[y,x,:3].max()-img[y,x,:3].min() for y,x in cov] or [0])
    if centre and len(cov)>=6:
        ld=np.median([luma(img[y,x,:3]) for y,x in cov]); kind='block'
    else:
        ld=None; kind='glyph'
    return kind,ld,chroma

def A_original(img,bar,fg): return over(img,bar)
def B_tint(img,bar,fg):
    o=img.copy(); o[...,:3]=fg; return over(o,bar)
def grey(img,inv):
    l=luma(img[...,:3]); l=1-l if inv else l
    o=img.copy(); o[...,:3]=l[...,None]; return o
def C_grey(img,bar,fg): return over(grey(img,fg[0]>0.5),bar)
def D_smart(img,bar,fg):
    k,ld,ch=classify(img)
    if ch>0.25: return A_original(img,bar,fg)
    if k=='glyph': return B_tint(img,bar,fg)
    inv=(ld<0.5)==(fg[0]>0.5)
    return over(grey(img,inv),bar)
def E_plate(img,bar,fg):
    base=np.zeros((N,N,3))+np.asarray(bar); pa=0.35
    base=base*(1-pa)+np.asarray(fg)*pa
    a=img[...,3:4]; return img[...,:3]*a+base*(1-a)
def F_outline(img,bar,fg):
    al=ndi.gaussian_filter(ndi.maximum_filter(img[...,3],size=3),1.0)*1.0
    al=np.clip(al*1.2,0,1)
    under=np.asarray(bar)*(1-al[...,None])+np.asarray(fg)*al[...,None]
    a=img[...,3:4]; return img[...,:3]*a+under*(1-a)
def G_smart_plate(img,bar,fg):
    # smart, but blocks keep colour and get a plate (hybrid)
    k,ld,ch=classify(img)
    return E_plate(img,bar,fg) if k=='block' else B_tint(img,bar,fg)
def H_smart_outline(img,bar,fg):
    k,ld,ch=classify(img)
    if ch>0.25: return F_outline(img,bar,fg)
    if k=='glyph': return B_tint(img,bar,fg)
    inv=(ld<0.5)==(fg[0]>0.5)
    g=grey(img,inv)
    al=np.clip(ndi.gaussian_filter(ndi.maximum_filter(img[...,3],size=3),1.0)*1.2,0,1)
    under=np.asarray(bar)*(1-al[...,None])+np.asarray(fg)*al[...,None]
    a=g[...,3:4]; return g[...,:3]*a+under*(1-a)

def probe(img):
    cov=[(y,x) for (x,y) in pts if img[y,x,3]>0.5]
    hit=[img[y,x,:3] for y,x in cov]
    chroma=max([h.max()-h.min() for h in hit] or [0])
    dom=float(np.median([luma(h) for h in hit])) if hit else 0.5
    return len(hit),chroma,dom
def shipped(img,bar,fg):
    n,ch,dom=probe(img); centre=img[16,16,3]>0.5
    if ch>0.25: return A_original(img,bar,fg)
    if centre and n>=6: return over(grey(img,(dom<0.5)==(fg[0]>0.5)),bar)
    return B_tint(img,bar,fg)
def body(img,bar,fg):
    n,ch,dom=probe(img)
    if ch>0.25: return A_original(img,bar,fg)
    if n<3: return B_tint(img,bar,fg)
    tgt=0.95 if fg[0]>0.5 else 0.05
    l=luma(img[...,:3]); sgn=-1 if tgt>0.5 else 1
    o=img.copy(); o[...,:3]=np.clip(tgt+sgn*np.abs(l-dom),0,1)[...,None]
    return over(o,bar)
approaches={'A original':A_original,'B flat tint':B_tint,'shipped smart':shipped,'body-to-ink':body}

def metrics(img,out,bar,fg,name):
    foot=img[...,3]>0.5
    dil=ndi.binary_dilation(foot,iterations=3)&~foot
    surround=out[dil].mean(0)
    body=np.median(out[foot],axis=0)
    S=min(1.0,cr(body,surround)/3.0)
    lo=luma(img[...,:3])[foot]; lt=luma(out)[foot]
    if lo.std()<0.02: D=1.0
    else:
        corr=abs(np.corrcoef(lo,lt)[0,1]) if lt.std()>1e-6 else 0.0
        D=corr*min(1.0,lt.std()/lo.std())
    ch=lambda c:(c.max(-1)-c.min(-1))
    co=ch(img[...,:3])[foot].mean()
    K=1.0 if co<0.05 else min(1.0,ch(out)[foot].mean()/co)
    return S,D,K
res={n:[] for n in approaches}
for iname,img in icons.items():
    for bname,bar in bars.items():
        fg=fgcolor(bar)
        for an,f in approaches.items():
            out=f(img,bar,fg); res[an].append((iname,bname)+metrics(img,out,bar,fg,iname))
print(f"{'approach':18s} {'silhouette':>8s} {'worst':>6s} {'detail':>7s} {'colour':>7s} {'combined':>9s}")
for an,r in res.items():
    V=np.array([x[2] for x in r]);D=np.array([x[3] for x in r]);K=np.array([x[4] for x in r])
    comb=V*D*(0.6+0.4*K)
    print(f"{an:18s} {V.mean():8.2f} {V.min():6.2f} {D.mean():7.2f} {K.mean():7.2f} {comb.mean():9.2f}")
print()
print('per-icon combined (mean over bars):')
names=list(icons)
print(f"{'':28s}"+''.join(f"{a[:12]:>14s}" for a in approaches))
for i in names:
    row=[]
    for an in approaches:
        v=[x for x in res[an] if x[0]==i]
        row.append(np.mean([x[2]*x[3]*(0.6+0.4*x[4]) for x in v]))
    print(f"{i:28s}"+''.join(f"{c:14.2f}" for c in row))
# contact sheet
S=3; cell=N*S; pad=6
show=['white','mid grey','black']
W=len(show)*(len(approaches)*cell+pad*2)+120
H=len(icons)*(cell+pad)+30
sheet=Image.new('RGB',(W,H),(60,60,60)); d=ImageDraw.Draw(sheet)
x0=110
for bi,b in enumerate(show):
    for ai,an in enumerate(approaches):
        d.text((x0+ai*cell,4),an.split()[0],fill=(255,255,255))
    for ri,(iname,img) in enumerate(icons.items()):
        fg=fgcolor(bars[b])
        for ai,(an,f) in enumerate(approaches.items()):
            out=np.clip(f(img,bars[b],fg),0,1)
            im=Image.fromarray((out*255).astype('uint8')).resize((cell,cell),Image.NEAREST)
            sheet.paste(im,(x0+ai*cell,22+ri*(cell+pad)))
        if bi==0: d.text((4,22+ri*(cell+pad)+cell//2),iname[:16],fill=(255,255,255))
    x0+=len(approaches)*cell+pad*2
sheet.save('icon-approaches.png')
