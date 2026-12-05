(function () {
  'use strict';

  const unknownGroup = '其他与待确认';
  const lecture = '讲座';
  const uncategorized = '其他';
  const unknownDiscipline = '待确认';
  const generalNotices = new Set(['校园公告', '通知与公告']);

  const contentRules = {
    学术邮箱: [
      ['科研与项目申报', /科研项目|项目申报|课题申报|基金|立项|申报|申请征集|项目指南|开放课题/iu],
      ['会议与征稿', /征稿|征文|论文征集|投稿|摘要提交|会议通知|学术会议|年会|会议注册|call for (papers|abstracts)/iu],
      ['竞赛与交流', /竞赛|大赛|交流项目|访学|暑期学校|夏令营|工作坊|workshop|实习/iu],
      ['学术管理与结果', /公示|评审|评选|表彰|获奖|学术诚信|报销|填报|学术管理|讲座回顾|讲座纪要|讲座录像/iu],
    ],
    图书馆: [
      ['数据库与检索培训', /数据库.{0,16}(?:培训|检索|实操)|文献检索|学术检索|信息素养|参考文献|endnote/iu],
      ['馆务与开放安排', /开馆|闭馆|开放时间|座位预约|自习区|馆舍|楼层|图书馆服务调整/iu],
      ['资源与借阅', /借阅|续借|还书|图书推荐|馆藏|新书|电子资源|数据库.{0,16}(?:试用|开通)|荐购|馆际互借/iu],
      ['阅读活动', /阅读|书展|书香|读书会|作品展|共读/iu],
    ],
    校团委: [
      ['志愿与社会实践', /志愿|社会实践|支教|公益|三下乡|志愿者/iu],
      ['学生组织与招募', /学生会|社团|学生组织|纳新|换届|干事|招募/iu],
      ['评优与公示', /评优|推优|评选|公示|获奖|表彰|优秀团员|先进团支部/iu],
      ['校园活动与报名', /比赛|竞赛|活动|报名|晚会|文化节|演出|团课|主题团日/iu],
    ],
    教务与学院: [
      ['招生与校园开放', /招生|录取|高考志愿|校园开放日|招生咨询|专业介绍/iu],
      ['课程与考试', /课程|考试|期末|补考|成绩|调课|缓考|教学安排/iu],
      ['选课与学籍', /选课|退课|学籍|转专业|修读|注册|休学|复学/iu],
      ['实习与就业', /实习|招聘|就业|宣讲会|校招|双选会/iu],
      ['项目与活动通知', /报名|申报|公示|申请|大赛|活动|项目|竞赛/iu],
    ],
    个人发件人: [
      ['学习科研交流', /作业|课件|科研|论文|课题|讨论|答疑|组会|学习资料/iu],
      ['活动转发', /转发|活动|邀请|分享|报名|竞赛|招募/iu],
      ['事务沟通', /确认|安排|预约|咨询|回复|申请|时间调整/iu],
    ],
    系统与行政: [
      ['账号与系统', /账号|账户|密码|系统|验证码|登录|权限|认证|服务升级|故障/iu],
      ['体育与场馆', /体育|场馆|健身|羽毛球|乒乓球|篮球|游泳|球场|体育馆|运动场/iu],
      ['行政与校园服务', /行政|假期|校历|服务|报修|餐厅|宿舍|交通|校园卡|财务|健康|心理咨询|访客|进校|入校|失物招领/iu],
      ['校园公告', /通知|公告|公示|会议|工作安排/iu],
    ],
    [unknownGroup]: [
      ['活动与机会', /报名|招募|活动|交流|竞赛|招聘|项目申报|征稿/iu],
      ['通知与公告', /通知|公告|公示|提醒|安排/iu],
    ],
  };

  const senderPatterns = [
    ['图书馆', /图书馆|图情中心|(?:^|[\s._-])library(?:$|[\s._-])|(?:^|[\s._-])lib(?:$|[\s._-])/iu],
    ['校团委', /团委|共青团|学生会|青年志愿者协会|(?:^|[\s._-])youth(?:$|[\s._-])/iu],
    ['学术邮箱', /学术(?:邮箱|邮件|通知|活动|交流|事务)|科研(?:管理|服务|处)|科技处|^academic(?:$|[\s._-](?!affairs(?:$|[\s._-])))|^research(?:$|[\s._-])/iu],
    ['教务与学院', /教务|教学事务|教育教学|学工部|学生事务|[^\s]{2,}(?:学院|书院)|本科生院|研究生院|招生(?:工作|办|处|组)|(?:^|[\s._-])(?:jwc|academic[\s._-]+affairs|registrar)(?:$|[\s._-])/iu],
    ['系统与行政', /系统|服务中心|技术支持|校园卡|信息化|信息中心|人事处|后勤|保卫处|宣传部|校办公室|党委办公室|财务处|体育中心|学生心理|^办公室$|深圳理工大学.{0,20}管理|(?:^|[\s._-])(?:no[._-]?reply|postmaster|mailer[._-]daemon|admin)(?:$|[\s._-])/iu],
  ];

  const disciplinePatterns = [
    ['计算机与人工智能', /计算机|人工智能|机器学习|深度学习|大模型|神经网络|计算机视觉|视觉识别|图像分割|自然语言处理|数据挖掘|编程|操作系统|数据结构|图形学|\b(?:AI|LLMs?|GPT|Python|Computer Science|deep learning|machine learning|computer vision)\b/iu],
    ['材料', /材料(?:科学|工程|化学|物理|表征|制备|设计|研究|方向|讲座|报告|与)|(?:先进|无机|金属|能源|功能|复合|纳米|生物|半导体|新)材料|聚合物|高分子|合金|晶体生长|纳米结构|\b(?:materials science|polymeric|nanoscale architecture|metallosupramolecular frameworks?)\b/iu],
    ['电子与微电子', /微电子|集成电路|半导体|芯片|电子信息|通信工程|射频|光电子|电力电子|晶体管|电路设计|\b(?:semiconductor|IC design|microelectronics)\b/iu],
    ['医学与生物医学工程', /生物医学|生医工|医学影像|医学|医疗|放射|临床|手术|角膜|视网膜|影像诊断|光学相干断层|\b(?:OCT|MRI|CT imaging|biomedical|medical imaging)\b/iu],
    ['药学与药物研发', /药学|药理|药物|新药|生物医药|医药研究|制剂|激酶调控剂|\b(?:pharmacology|pharmaceutical sciences?|nanomedicine|drug (?:design|discovery|delivery))\b/iu],
    ['生命科学', /生命科学|生物学|细胞|分子生物|基因组|蛋白质|微生物|遗传学|神经科学|免疫学|植物学|动物学|\b(?:genomics|molecular biology|life science)\b/iu],
    ['数学与统计', /数学|统计学|概率论|数值分析|微分方程|几何学|拓扑学|代数学|随机过程|数论|运筹学|\b(?:mathematics|statistics|stochastic)\b/iu],
    ['物理与天文', /物理学|量子|凝聚态|力学|天文学|宇宙学|粒子物理|光学|引力波|\b(?:physics|quantum|astronomy|cosmology)\b/iu],
    ['化学与化工', /化学|化工|催化|电化学|有机合成|分析化学|光化学|化学反应|\b(?:chemistry|catalysis)\b/iu],
    ['机械与自动化', /机械|自动化|机器人|控制工程|智能制造|机电|精密加工|控制系统|\b(?:robotics|automation|mechanical engineering)\b/iu],
    ['能源与环境', /新能源|可再生能源|电池|储能|能源|环境科学|碳中和|生态|污染|气候变化|水处理|\b(?:renewable energy|climate change|sustainability)\b/iu],
    ['人文与社会科学', /人文|社会科学|历史|哲学|社会学|文学|语言学|心理学|法学|政治学|艺术史|教育学|社会治理|\b(?:humanities|sociology|philosophy|linguistics)\b/iu],
    ['经济与管理', /经济|金融|管理学|工商管理|投资|商业模式|市场营销|供应链|会计|创业|\b(?:economics|finance|marketing|business administration)\b/iu],
    ['综合素养', /信息素养|学术规范|文献检索|论文写作|学术写作|职业规划|通识|生涯发展|时间管理|公共演讲|留学经验/iu],
  ];

  const activityTerms = '活动|竞赛|大赛|比赛|挑战赛|讲座|培训|工作坊|读书会|交流会|志愿者|夏令营|文化节|公开课';
  const activityTitle = new RegExp(activityTerms, 'iu');
  const registrationPrompt = /(?:扫码|点击|立即|在线|开放|开始)报名|报名(?:方式|时间|截止|入口|链接|通道|表单)|\bregister (?:now|online)\b/iu;
  const activityRegistration = new RegExp(
    `(?:${activityTerms})[^\\n。；;!?！？]{0,18}(?:报名|预约参加)|报名(?:参加|参与)?[^\\n。；;!?！？]{0,12}(?:${activityTerms})|\\bevent registration\\b`,
    'iu',
  );
  const registrationTopic = '活动报名';
  const topicPatterns = [
    ['竞赛', /竞赛|大赛|比赛|挑战赛|锦标赛|选拔赛|联赛|\b(?:competitions?|hackathons?)\b/iu],
    ['选课', /选课|退课|补选课程|改选课程|退补选|补退选|课程增选|\bcourse (?:selection|enrollment)\b/iu],
    ['考试', /考试|补考|缓考|考务|考场|四(?:、|与|和)?六级|\b(?:exams?|examinations?)\b/iu],
    ['奖助', /奖助|奖学金|助学金|助学贷款|学生资助|困难补助|勤工助学|\bscholarships?\b/iu],
    [registrationTopic, activityRegistration],
    ['科研与实践', /科研(?:项目|实习|实践|招募|训练|机会|申报)|课题(?:申报|征集|招募|项目)|课题组招新|项目(?:申报|立项)|本科生(?:科研|创新训练)|实验室招(?:募|新)|科研助理|社会实践|专业实践|暑期实践|实习(?:招募|申请)|攀登计划|大创项目|创新创业训练|三下乡|research (?:internship|opportunit(?:y|ies))/iu],
  ];

  const groups = Object.freeze(Object.keys(contentRules));
  const subjects = Object.freeze([...disciplinePatterns.map(([name]) => name), unknownDiscipline]);
  const topics = Object.freeze(topicPatterns.map(([name]) => name));

  const lectureTerms = /讲座|公开课|报告会|学术沙龙|(?:学术|邀请|特邀|专题|专场|系列|前沿|学科|名家|专家)报告|主旨报告|学术研讨会|学术分享会|技术分享会|\b(?:seminar|webinar|lecture|research talk|academic talk|colloquium)\b/iu;
  const followUp = /取消|改期|延期|更期|时间调整|地点调整|地点变更|时间更新|变更通知|\b(?:cancelled|canceled|postponed|rescheduled)\b/iu;
  const nonLecture = /征稿|征文|征集(?:论文|摘要)|投稿|招募|招新|招聘|征聘|评选|公示|获奖|讲座(?:\s*活动)?(?:回顾|总结|纪要|视频|录像|学分登记)|培训资料|报告合集|往期回顾|call for (?:papers|abstracts)|recruitment|lecture (?:notes|recording|slides)/iu;
  const meetingLabel = /^(?:(?:fw|fwd|转发)\s*[:：]\s*)?[【\[]\s*(?:会议通知|会议邀请|会议议程|论坛通知|大会通知)\s*[】\]]/iu;
  const presenter = /报告人|主讲人|演讲人|主讲嘉宾|演讲嘉宾|讲座嘉宾|主讲教师|报告题目|\b(?:speaker|lecturer|talk title)\s*[:：]/iu;
  const logistics = /活动时间|讲座时间|报告时间|活动地点|报告地点|讲座地点|举办地点|举行|举办|会议号|报名方式|扫码报名|参会方式|时间\s*[:：]|地点\s*[:：]|\b(?:time|date|venue|location|registration)\s*[:：]/iu;
  const bodySeparator = /^\s*(?:[-—]{2,}\s*(?:原始邮件|转发邮件|Original Message|Forwarded message)\s*[-—]{2,}|在.{0,100}写道\s*[:：])/imu;
  const emailPattern = /[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9\u00a1-\uffff](?:[a-z0-9\u00a1-\uffff.-]*[a-z0-9\u00a1-\uffff])?/iu;

  function normalize(value) {
    return String(value ?? '').normalize('NFKC').trim();
  }

  function typesFor(group) {
    const rules = groups.includes(group) ? contentRules[group] : contentRules[unknownGroup];
    return [lecture, ...rules.map(([type]) => type), uncategorized];
  }

  function getSender(row, senderRules) {
    const display = normalize(row.senderName);
    const email = (normalize(row.senderEmail).match(emailPattern)?.[0] || display.match(emailPattern)?.[0] || '').toLowerCase();
    const displayName = email ? display.replace(emailPattern, '').replace(/[<>"]/g, '').trim() : display;
    const key = email || (displayName ? 'name:' + displayName.toLowerCase() : 'unknown');
    const manualGroup = senderRules && Object.hasOwn(senderRules, key) ? senderRules[key] : null;
    if (groups.includes(manualGroup)) return { key, group: manualGroup };

    const mailboxName = email.split('@')[0];
    const organization = senderPatterns.find(([, pattern]) => pattern.test(displayName))
      || senderPatterns.find(([, pattern]) => pattern.test(mailboxName));
    if (organization) return { key, group: organization[0] };
    const personalName = /^(?:[\p{Script=Han}]{2,4}(?:老师|同学|教授)?|[a-z]+(?:[ .'-]+[a-z]+){1,3})$/iu;
    const institutionalName = /大学|学院|学校|部门|中心|协会|团队|通知|管理|办公室|委员会|官方|研究院|实验室|研究所|Mailbox|Support/iu;
    const looksPersonal = personalName.test(displayName) && !institutionalName.test(displayName);
    return { key, group: looksPersonal ? '个人发件人' : unknownGroup };
  }

  function isLecture(title, body) {
    if (meetingLabel.test(title)) return false;
    const namedLecture = lectureTerms.test(title);
    if (nonLecture.test(title) && !(namedLecture && followUp.test(title))) return false;
    if (namedLecture) return true;
    return presenter.test(body) && logistics.test(body);
  }

  function getType(group, title, body) {
    if (isLecture(title, body)) return lecture;
    const rules = contentRules[group];
    const titleMatch = rules.find(([, pattern]) => pattern.test(title));
    if (titleMatch && !generalNotices.has(titleMatch[0])) return titleMatch[0];
    const excerpt = body.slice(0, 1300);
    const bodyMatch = rules.find(([, pattern]) => pattern.test(excerpt));
    return bodyMatch?.[0] || titleMatch?.[0] || uncategorized;
  }

  function classifyDisciplines(title, body) {
    const excerpt = body.slice(0, 6000);
    const lines = excerpt.split(/\r?\n/);
    const topic = [...title.matchAll(/《([^》]+)》/gu)].map(match => match[1]);
    for (const match of excerpt.matchAll(/(?:题为|主题为|题目为)\s*[“"《]([^”"》\r\n]{3,350})[”"》]/gu)) topic.push(match[1]);
    for (const line of lines) {
      const field = line.match(/^\s*(?:报告题目|报告主题|讲座题目|讲座主题|讲题|主题|talk title|lecture title|topic)\s*[:：]\s*(.*)$/iu);
      if (field?.[1]) topic.push(field[1].trim());
    }
    const topicMatches = disciplinePatterns.filter(([, pattern]) => pattern.test(topic.join(' ')));
    if (topicMatches.length) return topicMatches.map(([discipline]) => discipline);
    const titleMatches = disciplinePatterns.filter(([, pattern]) => pattern.test(title));
    if (titleMatches.length) return titleMatches.map(([discipline]) => discipline);

    const content = lines.filter(line => !/^\s*(?:主办|承办|协办|主讲|报告人|地点|地址|联系人|嘉宾简介|主讲人简介|报告人简介|报告人介绍)/u.test(line))
      .join(' ').slice(0, 1600);
    const matches = disciplinePatterns.filter(([, pattern]) => pattern.test(content)).map(([discipline]) => discipline);
    return matches.length > 0 && matches.length <= 3 ? matches : [unknownDiscipline];
  }

  function classify(row = {}, senderRules = {}) {
    const { key, group } = getSender(row, senderRules);
    const title = normalize(row.subject);
    const body = normalize(row.body);
    const original = body.search(bodySeparator);
    const mainBody = original < 0 ? body : body.slice(0, original);
    const isForwarded = /^(?:\s*(?:fw|fwd|转发)\s*[:：])/iu.test(title);
    const classificationBody = isForwarded && mainBody.trim().length < 80 ? body : mainBody;
    const type = getType(group, title, classificationBody);
    const disciplines = type === lecture ? classifyDisciplines(title, classificationBody) : [];
    const topicBody = classificationBody.slice(0, 5000);
    const topicText = `${title}\n${topicBody}`;
    const hasRegistrationDetails = activityTitle.test(title) && registrationPrompt.test(topicBody);
    return {
      senderKey: key,
      senderGroup: group,
      type,
      disciplines,
      topics: topicPatterns.filter(([name, pattern]) => pattern.test(topicText)
        || (name === registrationTopic && hasRegistrationDetails)).map(([name]) => name),
      needsReview: group === unknownGroup || disciplines.includes(unknownDiscipline),
    };
  }

  const api = Object.freeze({ classify, groups, subjects, topics, typesFor });
  globalThis.CampusClassify = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
