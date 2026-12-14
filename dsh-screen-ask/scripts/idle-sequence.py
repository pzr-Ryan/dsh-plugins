from PIL import Image, ImageChops, ImageDraw
import glob, os
root=r'C:/Users/pwz-2/.dsh/plugin-sources/dsh-screen-ask/design/shots'
seq=os.path.join(root,'idle-seq')
files=sorted(glob.glob(os.path.join(seq,'f*.png')))
print('frames', len(files), Image.open(files[0]).size if files else None)
# face region inside 416x440 physical capture (2x of 208x220): local x 60..300, y 52..208
face=(60,52,300,208)
base=None; rows=[]
for f in files:
    im=Image.open(f).convert('RGB')
    face_im=im.crop(face)
    if base is None: base=face_im; rows.append((os.path.basename(f),0,im)); continue
    diff=ImageChops.difference(base, face_im).convert('L')
    h=diff.histogram()
    score=sum(v for i,v in enumerate(h) if i>30)
    rows.append((os.path.basename(f), score, im))
print('scores', [(n,s) for n,s,_ in rows])
sel=rows[::max(1,len(rows)//12)][:12]
tw,th=208,220
cols=6; rowsn=(len(sel)+cols-1)//cols
sheet=Image.new('RGB',(cols*tw,rowsn*(th+18)),(30,30,30))
d=ImageDraw.Draw(sheet)
for idx,(n,s,im) in enumerate(sel):
    x=(idx%cols)*tw; y=(idx//cols)*(th+18)
    sheet.paste(im.resize((tw,th)),(x,y))
    d.text((x+4,y+th+2),n+' '+str(s),fill=(255,255,255))
out=os.path.join(root,'idle-anim-sheet2.png')
sheet.save(out); print('sheet',out,sheet.size,len(sel))