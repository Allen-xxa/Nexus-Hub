import lunar from 'lunar-javascript';

function weekNumber(year, month, day) {
  const thursday = new Date(0);
  thursday.setUTCFullYear(year, month - 1, day);
  thursday.setUTCDate(day + 3 - (thursday.getUTCDay() + 6) % 7);
  return Math.ceil((thursday - Date.UTC(thursday.getUTCFullYear(), 0, 1) + 86400000) / 604800000);
}

export function clockCalendar(year, month, day, showWeek = true) {
  const solar = lunar.Solar.fromYmd(year, month, day);
  const date = solar.getLunar();
  return {
    civil: `${year}年${month}月${day}日 · 星期${solar.getWeekInChinese()}${showWeek ? ` · 第${weekNumber(year, month, day)}周` : ''}`,
    lunar: `农历${date.getMonthInChinese()}月${date.getDayInChinese()}`,
    // 干支年以立春日换年，月以节令换月；日随本地日期切换。
    pillars: `${date.getYearInGanZhiByLiChun()}年 · ${date.getMonthInGanZhi()}月 · ${date.getDayInGanZhi()}日`,
    festivals: [...new Set([...solar.getFestivals(), ...date.getFestivals(), ...(date.getJieQi() === '清明' ? ['清明节'] : [])])].join('、'),
  };
}
