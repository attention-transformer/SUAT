const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = path.join(__dirname, '..', 'src', 'mail-classify.js');
const sandbox = vm.createContext({});
if (fs.existsSync(source)) vm.runInContext(fs.readFileSync(source, 'utf8'), sandbox);
assert.ok(sandbox.CampusClassify, 'the browser script defines CampusClassify');
const { classify, groups, subjects, topics, typesFor } = sandbox.CampusClassify;

const academic = { senderName: '学术邮箱', senderEmail: 'Academic@example.edu' };
const library = { senderName: '图书馆', senderEmail: 'Library@example.edu' };
const youth = { senderName: '校团委', senderEmail: 'Youth@example.edu' };

const postponed = classify({ ...academic, subject: '角膜 OCT 图像分割讲座改期' });
assert.equal(postponed.senderKey, 'academic@example.edu');
assert.equal(postponed.senderGroup, '学术邮箱');
assert.equal(postponed.type, '讲座');
assert.deepEqual(Array.from(postponed.disciplines).sort(), ['医学与生物医学工程', '计算机与人工智能'].sort());
assert.equal(classify({ ...academic, senderName: '科研通知' }).senderKey, postponed.senderKey);
assert.equal(classify({ senderEmail: 'academic@example.edu' }).senderGroup, '学术邮箱');

assert.equal(classify({ ...academic, subject: '材料大会征稿：含学术讲座' }).type, '会议与征稿');
assert.equal(classify({ ...academic, subject: '通知', body: '报告题目：高分子材料\n报告人：某教授\n时间：下周三' }).type, '讲座');
assert.equal(classify({ ...library, subject: '知网数据库使用与检索培训' }).type, '数据库与检索培训');
assert.equal(classify({ ...youth, subject: '校园讲座志愿者招募' }).type, '志愿与社会实践');
assert.equal(classify({ ...academic, subject: '科研项目申报通知', body: '-----原始邮件-----\n专题讲座\n报告人：张老师\n时间：12月10日' }).type, '科研与项目申报');
assert.equal(classify({ ...academic, subject: '学术讲座邀请', body: '请见附件海报' }).needsReview, true);
assert.deepEqual(Array.from(classify({ ...academic, subject: '学术讲座邀请' }).disciplines), ['待确认']);
assert.deepEqual(Array.from(classify({ ...academic, subject: '学术讲座邀请', body: '请确认报名材料。' }).disciplines), ['待确认']);
assert.deepEqual(Array.from(classify({ ...academic, subject: '学术项目申报' }).disciplines), []);
assert.equal(classify({ ...academic, subject: '报告' }, { 'academic@example.edu': '图书馆' }).senderGroup, '图书馆');
assert.equal(classify({ senderName: '张小华', senderEmail: 'zhang@example.edu', subject: 'Python 技术分享会' }).senderGroup, '个人发件人');
assert.notEqual(classify({ senderName: '张小华', senderEmail: 'zhang@example.edu' }).senderKey, classify({ senderName: '张小华', senderEmail: 'zhang2@example.edu' }).senderKey);
const admissions = classify({ senderName: '学校招生工作组', senderEmail: 'enroll@example.edu', subject: '校园开放日：本科招生咨询' });
assert.equal(admissions.senderGroup, '教务与学院');
assert.equal(admissions.type, '招生与校园开放');
const sports = classify({ senderName: '体育中心', senderEmail: 'sports@example.edu', subject: '羽毛球场馆本周开放时间' });
assert.equal(sports.senderGroup, '系统与行政');
assert.equal(sports.type, '体育与场馆');
assert.equal(classify({ senderName: '体育中心', subject: '关于本周安排的通知', body: '羽毛球场馆开放，详情见附件。' }).type, '体育与场馆');
const services = classify({ senderName: '深圳理工大学校园安全管理', senderEmail: 'campus-safety@example.edu', subject: '访客进校预约通知' });
assert.equal(services.senderGroup, '系统与行政');
assert.equal(services.type, '行政与校园服务');
assert.equal(classify({ senderName: '办公室', senderEmail: 'office@example.edu' }).senderGroup, '系统与行政');
assert.equal(classify({ senderName: '网络信息中心' }).senderGroup, '系统与行政');
assert.equal(classify({ senderName: '党委宣传部' }).senderGroup, '系统与行政');
assert.equal(classify({ senderName: '学生心理发展与咨询中心' }).senderGroup, '系统与行政');
assert.equal(classify({ senderName: '学生学习书院' }).senderGroup, '教务与学院');
for (const group of groups) assert.ok(typesFor(group).includes('讲座'));
assert.ok(subjects.includes('材料'));

const contest = { subject: '关于校园程序设计竞赛报名的通知', body: '请有意向同学报名参加本次竞赛。' };
assert.deepEqual(
  [academic, library, youth].map(sender => {
    const result = classify({ ...sender, ...contest });
    return [result.senderGroup, result.type, result.topics && Array.from(result.topics)];
  }),
  [
    ['学术邮箱', '竞赛与交流', ['竞赛', '活动报名']],
    ['图书馆', '其他', ['竞赛', '活动报名']],
    ['校团委', '校园活动与报名', ['竞赛', '活动报名']],
  ],
);
const opportunities = classify({
  ...academic,
  subject: '选课与期末考试安排及校园机会汇总',
  body: '国家助学金申请已开放。科研实习招募志愿者。',
});
assert.deepEqual(Array.from(opportunities.topics), ['选课', '考试', '奖助', '科研与实践']);
assert.ok(opportunities.topics.every(label => topics.includes(label)));
assert.deepEqual(Array.from(classify({ ...library, subject: '场馆开放时间' }).topics), []);
const reply = classify({ ...library, subject: '回复：图书馆开放安排', body: '收到。\n-----原始邮件-----\n程序设计竞赛报名。' });
assert.deepEqual(Array.from(reply.topics), []);
const lectureRegistration = classify({ ...academic, subject: '医学影像学术讲座', body: '请同学们于周五前扫码报名。' });
assert.deepEqual(Array.from(lectureRegistration.topics), ['活动报名']);
const examRegistration = classify({ ...academic, subject: '大学英语考试', body: '报名方式：登录教务系统，点击报名。' });
assert.deepEqual(Array.from(examRegistration.topics), ['考试']);
console.log('CampusClassify browser-contract and classification assertions passed.');
