from PIL import Image, ImageDraw, ImageFilter, ImageChops
import numpy as np, os, math
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..'))
OUT=os.path.join(ROOT,'helper','idle'); os.makedirs(os.path.join(ROOT,'design','shots'),exist_ok=True)
raw=Image.open(os.path.join(ROOT,'design','openrouter-idle','raw','official-hug2.png')).convert('RGB')
cat_rgb=raw.crop((220,89,844,964)) # 624x875 confirmed base art
a=np.array(cat_rgb).astype(np.float32); rgb=a[:,:,:3]
mx=rgb.max(axis=2); chroma=mx-rgb.min(axis=2)
dist=np.sqrt(((255-rgb)**2).sum(axis=2))
alpha=np.clip((dist-12)/30.0,0,1); alpha[(mx>140)&(chroma<42)]=0
base_cat=Image.fromarray(np.concatenate([rgb,np.expand_dims(alpha*255,2)],axis=2).astype(np.uint8),'RGBA')
BODY=(20,26,30,255); OUTLINE=(92,58,34,255); TEAL=(102,177,145,255)
def cat_cover(img, box):
    lay=Image.new('RGBA',img.size,(0,0,0,0)); ImageDraw.Draw(lay).ellipse(box,fill=BODY); img.alpha_composite(lay)
def draw_closed_eye(img, x0, x1, y, sag, width=10):
    scale=4
    layer=Image.new('RGBA',(img.size[0]*scale,img.size[1]*scale),(0,0,0,0)); d=ImageDraw.Draw(layer)
    pts=[]
    for t in range(25):
        u=t/24.0; px=x0+(x1-x0)*u; py=y+sag*math.sin(math.pi*u)
        pts.append((px*scale,py*scale))
    d.line(pts,fill=OUTLINE,width=width*scale,joint='curve')
    r=width*scale/2.0
    d.ellipse((pts[0][0]-r,pts[0][1]-r,pts[0][0]+r,pts[0][1]+r),fill=OUTLINE)
    d.ellipse((pts[-1][0]-r,pts[-1][1]-r,pts[-1][0]+r,pts[-1][1]+r),fill=OUTLINE)
    img.alpha_composite(layer.resize(img.size,Image.LANCZOS))
def make_face(kind):
    cat=base_cat.copy()
    if kind=='idle': return cat
    if kind=='yawn':
        # final confirmed yawn expression: simple raised > < eyes + solid jade-ink triangle mouth
        lay=Image.new('RGBA',cat.size,(0,0,0,0)); d=ImageDraw.Draw(lay)
        d.rounded_rectangle((38,256,190,356),radius=26,fill=BODY)
        d.rounded_rectangle((308,254,470,356),radius=26,fill=BODY)
        cat.alpha_composite(lay)
        cat_cover(cat,(158,300,330,378))
        def draw_chevron(pts, width=9):
            scale=4
            layer=Image.new('RGBA',(cat.size[0]*scale,cat.size[1]*scale),(0,0,0,0)); c=ImageDraw.Draw(layer)
            p=[(x*scale,y*scale) for x,y in pts]
            c.line(p,fill=OUTLINE,width=width*scale,joint='curve')
            r=width*scale/2.0
            for a,b in (p[0],p[-1]): c.ellipse((a-r,b-r,a+r,b+r),fill=OUTLINE)
            cat.alpha_composite(layer.resize(cat.size,Image.LANCZOS))
        draw_chevron([(64,242),(154,262),(64,282)])
        draw_chevron([(444,238),(354,258),(444,278)])
        def rounded_poly_points(points, radius, steps=10):
            n=len(points); out=[]
            for i in range(n):
                p0=points[(i-1)%n]; p1=points[i]; p2=points[(i+1)%n]
                v1=(p0[0]-p1[0], p0[1]-p1[1]); v2=(p2[0]-p1[0], p2[1]-p1[1])
                l1=math.hypot(*v1); l2=math.hypot(*v2)
                r=min(radius, l1*0.45, l2*0.45)
                a=(p1[0]+v1[0]/l1*r, p1[1]+v1[1]/l1*r)
                b=(p1[0]+v2[0]/l2*r, p1[1]+v2[1]/l2*r)
                for t in range(steps+1):
                    u=t/steps
                    out.append(((1-u)*(1-u)*a[0]+2*(1-u)*u*p1[0]+u*u*b[0], (1-u)*(1-u)*a[1]+2*(1-u)*u*p1[1]+u*u*b[1]))
            return out
        scale=4
        layer=Image.new('RGBA',(cat.size[0]*scale,cat.size[1]*scale),(0,0,0,0)); md=ImageDraw.Draw(layer)
        pts=rounded_poly_points([(196,303),(294,303),(245,378)], 12, 12)
        md.polygon([(x*scale,y*scale) for x,y in pts],fill=(122,175,153,255))
        cat.alpha_composite(layer.resize(cat.size,Image.LANCZOS))
        return cat
    # close the teal half-moon eyes -> happy closed arcs
    cat_cover(cat,(36,250,184,356))   # left eye
    cat_cover(cat,(309,248,469,356))  # right eye
    draw_closed_eye(cat, 60, 158, 300, 16, 10)
    draw_closed_eye(cat, 332, 446, 297, 16, 10)
    return cat
def compose(kind):
    cat=make_face(kind)
    W=H=640
    canvas=Image.new('RGBA',(W,H),(0,0,0,0))
    # cat layer 330 wide at left 155 top 30 (confirmed proportion)
    cw=330; ch=round(cat.size[1]*cw/cat.size[0])
    cat_s=cat.resize((cw,ch),Image.LANCZOS)
    cat_left=(W-cw)//2; cat_top=30
    # ball geometry centered (320,392), diameter 320
    bx,by,R=320,392,160; bx0,by0,bx1,by1=bx-R,by-R,bx+R,by+R
    # cat behind ball
    canvas.alpha_composite(cat_s,(cat_left,cat_top))
    star=Image.open(os.path.join(ROOT,'helper','idle','starry.webp')).convert('RGB').resize((2*R,2*R),Image.LANCZOS)
    mask=Image.new('L',(2*R,2*R),0); ImageDraw.Draw(mask).ellipse((0,0,2*R-1,2*R-1),fill=255)
    canvas.paste(star,(bx0,by0),mask)
    clip=Image.new('L',(W,H),0); clip.paste(mask,(bx0,by0)); clipf=np.array(clip).astype(np.float32)/255.0
    overlay=Image.new('RGBA',(W,H),(0,0,0,0)); od=ImageDraw.Draw(overlay)
    od.ellipse((bx0+2,by0+2,bx1-2,by1-2),outline=(190,225,255,95),width=4)
    od.arc((bx0+26,by0+18,bx1-26,by0+120),195,335,fill=(255,255,255,85),width=7)
    od.ellipse((bx0+10,by0+R+10,bx1-10,by1-6),fill=(2,8,26,40))
    ov=np.array(overlay); ov[:,:,3]=(ov[:,:,3]*clipf).astype(np.uint8); canvas.alpha_composite(Image.fromarray(ov,'RGBA'))
    ring=Image.new('RGBA',(W,H),(0,0,0,0)); rd=ImageDraw.Draw(ring)
    rd.ellipse((bx0,by0,bx1-1,by1-1),outline=(9,13,24,240),width=4)
    rd.ellipse((bx0-2,by0-2,bx1+1,by1+1),outline=(200,228,255,40),width=2)
    canvas.alpha_composite(ring)
    # contact shadow on ball top under cat
    cs=Image.new('RGBA',(W,H),(0,0,0,0)); cd=ImageDraw.Draw(cs); cd.ellipse((bx0+34,by0-8,bx1-34,by0+64),fill=(2,6,18,165)); cs=cs.filter(ImageFilter.GaussianBlur(14))
    csa=np.array(cs); csa[:,:,3]=(csa[:,:,3]*clipf).astype(np.uint8); canvas.alpha_composite(Image.fromarray(csa,'RGBA'))
    # paws overlay on ball (confirmed masks)
    def paste_paw(cx,cy,rx,ry):
        m=Image.new('L',cat.size,0); ImageDraw.Draw(m).ellipse((cx-rx,cy-ry,cx+rx,cy+ry),fill=255)
        paw=cat.copy(); paw.putalpha(Image.composite(cat.split()[3],Image.new('L',cat.size,0),m))
        paw_s=paw.resize((cw,ch),Image.LANCZOS)
        canvas.alpha_composite(paw_s,(cat_left,cat_top))
    paste_paw(100,470,86,80)
    paste_paw(497,432,92,86)
    # crop content region (120,10,520,580) -> 400x570, export 420x600
    crop=canvas.crop((120,10,520,580)).resize((420,600),Image.LANCZOS)
    out=Image.new('RGBA',(640,640),(0,0,0,0)); out.alpha_composite(crop,(110,20))
    crop.save(os.path.join(OUT,'cat-'+kind+'.png'))
    print('saved',kind,crop.size)
    # check image on dark bg
    bg=Image.new('RGBA',(420,600),(42,52,64,255)); bg.alpha_composite(crop); bg.convert('RGB').save(os.path.join(ROOT,'design','shots','idle-frame-'+kind+'-check.png'))
    return crop
for kind in ['idle','blink','yawn']:
    compose(kind)
