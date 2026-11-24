/* 指标给人看的名字。目录（catalog.data.ts、lab.ts）里的名字是 LOINC 的英文全称或 mirobody 的英文名，直接给人看太长、也不是用户的语言；
   这里给常见的（可穿戴、体征、化验单常见项目）配上界面文字，跟着界面语言走；没配的照目录原样显示。
   分类（model.ts 的 categoryOf）仍按目录的英文名分，和这里无关。 */
import { domain } from "@pol/locale/words";

const t = domain("health");

const NAMES: Record<string, () => string> = {
  /* 可穿戴（WHOOP 等） */
  "x:hrv_rmssd": () => t("心率变异性（RMSSD）"),
  "loinc:40443-4": () => t("静息心率"),
  "loinc:59408-5": () => t("血氧饱和度"),
  "x:skin_temperature": () => t("皮肤温度"),
  "x:recovery_score": () => t("恢复分数"),
  "x:strain": () => t("全天负荷"),
  "x:daily_calories_total": () => t("全天消耗"),
  "x:daily_heart_rate_avg": () => t("全天平均心率"),
  "x:daily_heart_rate_max": () => t("全天最高心率"),
  "x:daily_sleep_respiratory_rate": () => t("睡眠呼吸频率"),
  "loinc:103213-5": () => t("在床时长"),
  "x:daily_awake_time": () => t("清醒时长"),
  "x:daily_light_sleep": () => t("浅睡"),
  "x:daily_deep_sleep": () => t("深睡"),
  "x:daily_rem_sleep": () => t("快速眼动睡眠"),
  "x:daily_sleep_cycle_times": () => t("睡眠周期数"),
  "loinc:103211-9": () => t("夜间醒来次数"),
  "x:sleep_efficiency": () => t("睡眠效率"),
  "x:sleep_performance": () => t("睡眠表现"),
  "x:sleep_consistency": () => t("睡眠规律性"),
  "x:sleep_nap": () => t("小睡"),
  "x:workout_strain": () => t("运动负荷"),
  "x:heart_rate_max": () => t("运动最高心率"),
  "loinc:55412-1": () => t("运动距离"),
  "x:max_heart_rate_profile": () => t("最大心率（档案）"),
  /* Apple 健康 */
  "loinc:112429-6": () => t("心率变异性（SDNN）"),
  "x:walking_heart_rate": () => t("步行平均心率"),
  "x:recovery_time": () => t("心率恢复（1 分钟）"),
  "loinc:9279-1": () => t("呼吸频率"),
  "x:vo2_max": () => t("最大摄氧量"),
  "x:walking_speed": () => t("步行速度"),
  "x:walking_asymmetry_percentage": () => t("步行不对称性"),
  "loinc:112434-6": () => t("双脚支撑时间"),
  "loinc:112431-2": () => t("上楼速度"),
  "loinc:112430-4": () => t("下楼速度"),
  "loinc:64098-7": () => t("六分钟步行距离"),
  "loinc:41982-0": () => t("体脂率"),
  "loinc:91557-9": () => t("去脂体重"),
  "x:waist_circumference": () => t("腰围"),
  "x:wrist_temperature": () => t("睡眠时手腕温度"),
  "loinc:61006-3": () => t("灌注指数"),
  "loinc:112427-0": () => t("步行与跑步距离"),
  "loinc:100304-5": () => t("已爬楼层"),
  "loinc:41981-2": () => t("活动消耗"),
  "x:calories_basal": () => t("静息消耗"),
  "x:active_time": () => t("锻炼时间"),
  "x:sleep_asleep_rem": () => t("快速眼动片段"),
  "x:sleep_asleep_deep": () => t("深睡片段"),
  "x:sleep_asleep_core": () => t("核心睡眠片段"),
  "x:sleep_awake": () => t("清醒片段"),
  "x:sleep_unspecified": () => t("睡眠片段（未分期）"),
  "loinc:2339-0": () => t("血糖"),
  /* 体征 */
  "loinc:8867-4": () => t("心率"),
  "loinc:8302-2": () => t("身高"),
  "loinc:29463-7": () => t("体重"),
  "loinc:39156-5": () => t("体重指数（BMI）"),
  "loinc:8480-6": () => t("收缩压"),
  "loinc:8462-4": () => t("舒张压"),
  "loinc:8310-5": () => t("体温"),
  "loinc:55423-8": () => t("步数"),
  /* 化验：血常规 */
  "loinc:26464-8": () => t("白细胞计数"),
  "loinc:789-8": () => t("红细胞计数"),
  "loinc:718-7": () => t("血红蛋白"),
  "loinc:4544-3": () => t("红细胞压积"),
  "loinc:20570-8": () => t("红细胞压积"),
  "loinc:787-2": () => t("平均红细胞体积"),
  "loinc:785-6": () => t("平均红细胞血红蛋白含量"),
  "loinc:786-4": () => t("平均红细胞血红蛋白浓度"),
  "loinc:26515-7": () => t("血小板计数"),
  "loinc:770-8": () => t("中性粒细胞百分比"),
  "loinc:736-9": () => t("淋巴细胞百分比"),
  "loinc:5905-5": () => t("单核细胞百分比"),
  "loinc:713-8": () => t("嗜酸性粒细胞百分比"),
  "loinc:706-2": () => t("嗜碱性粒细胞百分比"),
  "loinc:6742-1": () => t("红细胞形态"),
  /* 化验：血糖、血脂、肝肾功能 */
  "loinc:2345-7": () => t("血糖"),
  "loinc:1558-6": () => t("空腹血糖"),
  "loinc:4548-4": () => t("糖化血红蛋白"),
  "loinc:2093-3": () => t("总胆固醇"),
  "loinc:2085-9": () => t("高密度脂蛋白胆固醇"),
  "loinc:18262-6": () => t("低密度脂蛋白胆固醇"),
  "loinc:13457-7": () => t("低密度脂蛋白胆固醇（计算）"),
  "loinc:9830-1": () => t("总胆固醇 / 高密度脂蛋白"),
  "loinc:2571-8": () => t("甘油三酯"),
  "loinc:1742-6": () => t("谷丙转氨酶（ALT）"),
  "loinc:1920-8": () => t("谷草转氨酶（AST）"),
  "loinc:6768-6": () => t("碱性磷酸酶"),
  "loinc:1751-7": () => t("白蛋白"),
  "loinc:2160-0": () => t("肌酐"),
  "loinc:3094-0": () => t("尿素氮"),
  "loinc:3084-1": () => t("尿酸"),
  "loinc:62238-1": () => t("估算肾小球滤过率（eGFR）"),
  "loinc:98979-8": () => t("估算肾小球滤过率（eGFR，2021）"),
  "loinc:2132-9": () => t("维生素 B12"),
  "loinc:62292-8": () => t("25-羟基维生素 D"),
  "loinc:19171-8": () => t("甲胎蛋白（AFP）"),
  /* 化验：乙肝 */
  "loinc:16935-9": () => t("乙肝表面抗体"),
  "loinc:22322-2": () => t("乙肝表面抗体（定性）"),
  /* 化验：尿常规 */
  "loinc:5778-6": () => t("尿颜色"),
  "loinc:5767-9": () => t("尿外观"),
  "loinc:5811-5": () => t("尿比重"),
  "loinc:5803-2": () => t("尿酸碱度（pH）"),
  "loinc:20454-5": () => t("尿蛋白"),
  "loinc:25428-4": () => t("尿糖"),
  "loinc:5794-3": () => t("尿隐血"),
  "loinc:5799-2": () => t("尿白细胞酯酶"),
  "loinc:5821-4": () => t("尿白细胞（镜检）"),
  "loinc:13945-1": () => t("尿红细胞（镜检）"),
  "loinc:11277-1": () => t("尿鳞状上皮细胞"),
  "loinc:24124-0": () => t("尿管型"),
  "loinc:49755-2": () => t("尿结晶"),
  "loinc:25145-4": () => t("尿细菌"),
  "loinc:32356-8": () => t("尿酵母菌"),
  "loinc:8247-9": () => t("尿黏液"),
};

/** 指标给人看的名字：配过的按界面语言，没配的照目录原样 */
export function metricName(code: string, name: string): string {
  const f = Object.hasOwn(NAMES, code) ? NAMES[code] : undefined;
  return f ? f() : name;
}

/** 名字（界面语言）里有这几个字的指标代码：搜索时也认用户自己语言的名字（「体重」找得到 Body Weight） */
export function codesNamed(q: string): string[] {
  const k = q.trim().toLowerCase();
  if (!k) return [];
  return Object.keys(NAMES).filter((code) => (NAMES[code] as () => string)().toLowerCase().includes(k));
}

/** 定性结果常见的英文写法（化验单原样存的）→ 界面语言；别的（「0-1」「+」、中文）原样 */
const RESULTS: Record<string, () => string> = {
  positive: () => t("阳性"),
  pos: () => t("阳性"),
  negative: () => t("阴性"),
  neg: () => t("阴性"),
  "weakly positive": () => t("弱阳性"),
  reactive: () => t("阳性"),
  "non-reactive": () => t("阴性"),
  nonreactive: () => t("阴性"),
  normal: () => t("正常"),
  abnormal: () => t("异常"),
  trace: () => t("微量"),
  detected: () => t("检出"),
  "not detected": () => t("未检出"),
  absent: () => t("未见"),
  present: () => t("可见"),
  none: () => t("未见"),
  nil: () => t("未见"),
  few: () => t("少量"),
  rare: () => t("偶见"),
  occasional: () => t("偶见"),
  moderate: () => t("中等量"),
  many: () => t("大量"),
  numerous: () => t("大量"),
  clear: () => t("清亮"),
  hazy: () => t("微浑"),
  cloudy: () => t("浑浊"),
  turbid: () => t("浑浊"),
  "slightly turbid": () => t("微浑"),
  yellow: () => t("黄色"),
  "pale yellow": () => t("淡黄色"),
  "light yellow": () => t("淡黄色"),
  "dark yellow": () => t("深黄色"),
  straw: () => t("淡黄色"),
  amber: () => t("琥珀色"),
  colorless: () => t("无色"),
  colourless: () => t("无色"),
  orange: () => t("橙色"),
  red: () => t("红色"),
  brown: () => t("棕色"),
};

export function resultText(text: string): string {
  const k = text.trim().toLowerCase().replace(/\s+/g, " ");
  const f = Object.hasOwn(RESULTS, k) ? RESULTS[k] : undefined;
  return f ? f() : text;
}
