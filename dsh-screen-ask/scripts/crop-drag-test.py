from PIL import Image
import os
root=r'D:/DSH/deepseek/dsh-plugins/dsh-screen-ask/design/shots'
Image.open(os.path.join(root,'drag-before.png')).crop((950,780,1520,1340)).save(os.path.join(root,'drag-before-crop.png'))
Image.open(os.path.join(root,'drag-after.png')).crop((600,520,1180,1080)).save(os.path.join(root,'drag-after-crop.png'))
Image.open(os.path.join(root,'drag-woken.png')).crop((40,820,1200,1120)).save(os.path.join(root,'drag-woken-crop.png'))
print('cropped')