'use strict';
/** 图像分析辅助：判断 OCR 文字是否有效，以及把截图压缩成可经 stdout NDJSON 传输的 JPEG。 */

/** 有效文字：至少包含 2 个字母/数字/汉字等文字字符（忽略空白与标点符号）。 */
function isMeaningfulOcrText(text) {
  const s = String(text ?? '');
  const matches = s.match(/[\p{L}\p{N}]/gu);
  return Boolean(matches && matches.length >= 2);
}

/** 识别文字少于该字数时，额外判断它是否带有明显含义；否则改用图像搜索。 */
const LOW_TEXT_THRESHOLD = 8;

// 常见中文词：短文本里出现这些词即视为有明确主题/意图，继续走文字搜索。
const ZH_TERMS = [
  '视频','图片','图像','电影','电视','电视剧','音乐','软件','游戏','手机','电脑','系统','设置','登录','登陆','注册','密码','会员','订单','支付','退款',
  '下载','安装','删除','更新','版本','教程','帮助','搜索','查询','播放','暂停','收藏','分享','评论','消息','通知','首页','用户','账号','帐号','退出',
  '开始','结束','确定','取消','确认','保存','提交','发送','接收','打开','关闭','返回','继续','上一页','下一页','错误','失败','成功','警告','提示','信息',
  '详情','查看','更多','全部','后台','前台','工作区','文件','文件夹','文档','表格','幻灯片','浏览器','网页','网站','链接','地址','端口','网络','连接',
  '服务','服务器','客户端','数据','数据库','缓存','日志','配置','模型','接口','请求','响应','密钥','价格','费用','预算','账号','综合','检测','识别',
  '文字','翻译','计算','总结','分析','解释','推荐','比较','区别','意思','含义','是什么','为什么','怎么做','怎么办','哪个','哪些','哪里','多少','时间','问题',
  '日期','今天','明天','昨天','现在','月份','星期','名称','标题','按钮','菜单','窗口','页面','屏幕','桌面','选区','浮窗','截图','剪贴板','复制','粘贴',
  '编辑','输入','输出','上传','附件','头像','昵称','电话','邮箱','等级','积分','优惠','活动','直播','小说','漫画','动漫','综艺','短剧','频道','栏目',
  '分类','排行','热播','全集','高清','免费','付费','抢先','独播','预告','花絮','片花','演员','导演','剧情','简介','评分','热度','弹幕','画质','线路',
  '选集','倍速','投屏','字幕','声音','音量','清晰度','广告','举报','投诉','客服','隐私','协议','条款','关于','版权','联系','我们','发现','探索','广场',
  '动态','关注','粉丝','私信','社区','话题','短视频','热门','精选','结果','相关','猜你想搜','大家都在搜','百度','必应','谷歌','你好','谢谢','请问',
  '确认删除','确定要','真的吗','怎么办','第','集','季','期','章','回','节','话','篇','卷','部','页',
];

// 常见英文/技术词：仅作短文本含义判断，不做完整分词。
const EN_TERMS = [
  'hello','world','video','image','photo','picture','movie','film','music','software','game','phone','computer','system','settings','login','logout',
  'sign','register','password','account','order','payment','refund','download','install','delete','update','version','help','search','query','play',
  'pause','save','cancel','confirm','submit','send','open','close','back','next','error','failed','success','warning','info','details','more','file',
  'folder','document','browser','website','link','address','network','connect','server','client','data','database','cache','log','config','model',
  'api','request','response','key','price','cost','budget','text','translate','analyze','analysis','summarize','explain','compare','difference',
  'meaning','question','privacy','terms','contact','about','admin','home','menu','window','page','screen','desktop','copy','paste','edit','input',
  'output','upload','share','comment','message','notification','profile','avatar','email','settings','windows','deepseek','harness','javascript',
  'python','typescript','node','html','css','json','http','https','openai','chrome','edge','firefox','excel','word','powerpoint','github',
];

/**
 * 评估刚识别出的 OCR 文字：
 * - 有效字符充足（>= LOW_TEXT_THRESHOLD）→ 用文字搜索；
 * - 字数很少 → 看是否出现疑问句式、常见词、编号/日期/金额/错误码/网址等明显语义信号；
 * - 字少且没有任何明显含义 → 建议改用所选区域截图做图像搜索分析。
 * @returns {{preferImage:boolean, significantChars:number, lowText:boolean, meaningful:boolean, signals:string[], reason:string}}
 */
function assessOcrText(text) {
  const raw = String(text ?? '');
  const s = raw.replace(/\s+/g, ' ').trim();
  const significant = s.match(/[\p{L}\p{N}]/gu) || [];
  const significantChars = significant.length;
  if (significantChars === 0) {
    return { preferImage: true, significantChars: 0, lowText: true, meaningful: false, signals: [], reason: 'no-text' };
  }
  const lowText = significantChars < LOW_TEXT_THRESHOLD;
  if (!lowText) {
    return { preferImage: false, significantChars, lowText: false, meaningful: true, signals: ['enough-text'], reason: 'enough-text' };
  }
  const compact = s.replace(/\s+/g, '');
  const signals = [];
  // 疑问语气或疑问词
  if (/[?？]/.test(s) || /(什么|怎么|怎样|如何|为什么|为何|哪[里儿个些]?|谁|何时|多少|几[个时点号]|是否|能否|可以吗|吗$|呢$)/.test(compact)) signals.push('question');
  if (/\b(how|what|why|when|where|which|who|whose|whom)\b/i.test(s)) signals.push('question-en');
  // 中文常见词
  for (const term of ZH_TERMS) {
    if (term.length === 1) continue;
    if (compact.includes(term)) { signals.push('zh-term:' + term); break; }
  }
  // 英文常见词
  for (const term of EN_TERMS) {
    if (new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(s)) { signals.push('en-term:' + term); break; }
  }
  // 编号/日期/金额/时间/单位
  if (/第\s*[0-9一二三四五六七八九十百千]+\s*[集季期章回节话部卷篇页]/.test(s)) signals.push('serial');
  if (/\b\d{1,2}\s*[:：]\s*\d{2}\b/.test(s) || /\b(?:19|20)\d{2}[-/.年]\d{1,2}(?:[-/.月]\d{1,2})?/.test(s) || /\d+(?:\.\d+)?\s*(?:%|％|元|块|美元|分钟|小时|秒|GB|MB|KB|km|kg|℃|°C)/i.test(s)) signals.push('number-context');
  // 网址/邮箱/版本号/错误码
  if (/https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[\w.-]+/.test(s)) signals.push('url-or-email');
  if (/\b\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(s) || /(?:^|\s)v?\d+\.\d+(?:\.\d+)?(?:$|\s)/i.test(s)) signals.push('version');
  if (/\b[A-Z][A-Z0-9_]{1,7}\b/.test(s) || /\b(?:error|err|code|http|status)\b/i.test(s) || /\b[45]\d{2}\b/.test(s)) signals.push('code');
  const meaningful = signals.length > 0;
  return {
    preferImage: !meaningful,
    significantChars,
    lowText: true,
    meaningful,
    signals,
    reason: meaningful ? 'short-meaningful' : 'short-meaningless',
  };
}

/**
 * 把 nativeImage 压缩为 base64 JPEG，保证 JSON 行不会超出宿主 1MB 的 stdout 缓冲。
 * @returns {{mimeType:'image/jpeg', data:string, bytes:number, width:number, height:number}}
 */
function prepareVisionImage(image, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : 450 * 1024;
  const maxSide = Number.isFinite(options.maxSide) ? options.maxSide : 1280;
  const minSide = 320;
  const initial = image.getSize();
  if (!initial || !initial.width || !initial.height) throw new Error('图像为空，无法准备图像分析。');
  let width = initial.width;
  let height = initial.height;
  const fit = (w, h) => {
    const side = Math.max(w, h);
    if (side <= maxSide) return { w, h };
    const scale = maxSide / side;
    return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
  };
  let size = fit(width, height);
  width = size.w; height = size.h;
  let current = (width !== initial.width || height !== initial.height)
    ? image.resize({ width, height, quality: 'good' })
    : image;
  let quality = 82;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const buffer = current.toJPEG(quality);
    if (buffer && buffer.length > 0 && buffer.length <= maxBytes) {
      return { mimeType: 'image/jpeg', data: buffer.toString('base64'), bytes: buffer.length, width, height };
    }
    if (quality > 54) {
      quality -= 10;
      continue;
    }
    if (Math.max(width, height) <= minSide) break;
    const nextW = Math.max(1, Math.round(width * 0.82));
    const nextH = Math.max(1, Math.round(height * 0.82));
    if (nextW === width && nextH === height) break;
    width = nextW; height = nextH;
    current = current.resize({ width, height, quality: 'good' });
    quality = 72;
  }
  throw new Error('无法把截图压缩到可传输大小。');
}

module.exports = { isMeaningfulOcrText, assessOcrText, LOW_TEXT_THRESHOLD, prepareVisionImage };
