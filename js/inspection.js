/**
 * 年审计划模块：参考日期、部门分组建议、确认与改期
 * 仅 annual_inspection_manual === true 的日期进入维保日历。
 */
// 年审页用「滚动月份」而不是自然年 1-12 月：从本月起往后 12 个月，跨年自动接上，
// 标签只写「12月 / 1月 / 2月…」，顺着排不会弄错年份。
// 默认落在「下个月」（12 月打开就直接是 1 月），因为下个月的年审要提前约特检院。
function _ymShift(year, month, delta) {
  const d = new Date(year, month - 1 + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}
function inspectionMonths() {
  const now = new Date();
  const list = [];
  for (let i = 0; i < 12; i++) list.push(_ymShift(now.getFullYear(), now.getMonth() + 1, i));
  return list;
}
const _inspDefault = _ymShift(new Date().getFullYear(), new Date().getMonth() + 1, 1);
let inspectionPlanYear = _inspDefault.year;
let inspectionPlanMonth = _inspDefault.month;

function getInspectionDepartment(d) {
  const district = d.district || '';
  const street = d.street || d.address || '';
  if (district === '福田区') return '机电一部';
  if (district === '龙岗区') return (street.includes('布吉') || street.includes('吉华')) ? '机电一部' : '机电三部';
  if (['罗湖区', '盐田区', '大鹏新区', '坪山区'].includes(district)) return '机电二部';
  if (district === '南山区') return '机电四部';
  if (district === '龙华区') return '机电五部';
  if (district === '光明区') return '机电六部';
  if (district === '宝安区') {
    // 七部辖区 = 福永/沙井/松岗；福海街道 2016 年由福永析出，同属七部。
    // 2026-12-22 用户确认：深圳市宝安区福永祥海五金厂（福海街道）由机电七部负责年审。
    // street 与 address 一起看，避免「福海街道」但地址写「福永新和…」这类漏判。
    const area = street + '|' + (d.address || '');
    return (area.includes('福永') || area.includes('福海') || area.includes('沙井') || area.includes('松岗')) ? '机电七部' : '机电六部';
  }
  return '待人工确认';
}

// 年审日历与维保日历共用 DataManager 的排期计算，禁止自行推算周期，避免两边数据不一致。
// 统一走 scheduleByYear（按年缓存、随 regenerateSchedule 失效），避免本地改期/确认年审后
// 年审页滚到明年仍显示旧排期。
function _scheduleForYear(year) {
  return DataManager.scheduleByYear(year);
}
function getMaintenanceScheduleByDay(year, month) {
  const result = {};
  const days = new Date(year, month, 0).getDate();
  for (let day = 1; day <= days; day++) result[day] = { total: 0, devices: [] };
  const prefix = year + '-' + String(month).padStart(2, '0') + '-';
  _scheduleForYear(year).forEach(function(entry) {
    if (!entry.date || !entry.date.startsWith(prefix)) return;
    const day = Number(entry.date.slice(-2));
    if (!result[day]) return;
    result[day] = { total: entry.total || 0, devices: entry.devices || [] };
  });
  return result;
}

function getMaintenanceLoad(year, month) {
  const scheduleByDay = getMaintenanceScheduleByDay(year, month);
  const loads = {};
  Object.keys(scheduleByDay).forEach(function(day) { loads[day] = scheduleByDay[day].total; });
  return loads;
}

/**
 * 维保e站 导出的「下次检验 / 检测日期」对未来月份只精确到月，
 * 落到库里统一是该月最后一天（如 2027-01-31）——它不是法定检验日。
 * 若照搬就会把整月设备全堆在月末一天，所以这里按「特检院机电部门」分组，
 * 把各组铺到当月不同周的工作日，并在每周内挑维保量最低的一天，方便约检、不撞维保。
 * 定期检验与自行检测都需特检院到场、都要提前预约；建议日只是排期参考，
 * 管理员点「同意此建议」确认后才写入维保日历。
 */
// 固定公历的法定假期，特检院不排约检；农历假期与调休请管理员确认时自行改期
const FIXED_HOLIDAYS = { 1: [1], 5: [1, 2, 3], 10: [1, 2, 3, 4, 5, 6, 7] };
function _suggestDays(year, month, groupCount, loads) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const closed = FIXED_HOLIDAYS[month] || [];
  const workdays = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const wd = new Date(year, month - 1, d).getDay();
    if (wd === 0 || wd === 6 || closed.indexOf(d) !== -1) continue;
    workdays.push(d);
  }
  const byLoad = function(a, b) { return (loads[a] || 0) - (loads[b] || 0) || a - b; };
  // 按周分桶（每 7 天一桶），每桶取维保量最低的工作日，让建议均匀铺满整月
  const picked = [];
  for (let start = 1; start <= daysInMonth && picked.length < groupCount; start += 7) {
    const end = Math.min(start + 6, daysInMonth);
    const cand = workdays.filter(d => d >= start && d <= end).sort(byLoad);
    if (cand.length && picked.indexOf(cand[0]) === -1) picked.push(cand[0]);
  }
  // 周桶不够（组数多）时补日期：优先维保量低、且与已选日期至少隔 2 天，避免全挤在一周
  workdays.slice().sort(byLoad).forEach(function(d) {
    if (picked.length >= groupCount || picked.indexOf(d) !== -1) return;
    if (picked.some(function(p) { return Math.abs(p - d) < 2; })) return;
    picked.push(d);
  });
  // 还不够就放宽间隔补满，保证每组都有独立日期
  workdays.forEach(function(d) {
    if (picked.length < groupCount && picked.indexOf(d) === -1) picked.push(d);
  });
  return picked;
}

function getInspectionSuggestions(year, month) {
  const prefix = year + '-' + String(month).padStart(2, '0');
  const refs = DataManager.devices.filter(d => String(d.annual_inspection_date || '').startsWith(prefix) && d.annual_inspection_manual !== true);
  if (!refs.length) return [];
  const loads = getMaintenanceLoad(year, month);
  const byDept = {};
  refs.forEach(function(d) {
    const dep = getInspectionDepartment(d);
    if (!byDept[dep]) byDept[dep] = [];
    byDept[dep].push(d);
  });
  // 台数多的部门优先挑维保量轻的周；同名排序保证每次打开结果稳定
  const depts = Object.keys(byDept).sort(function(a, b) {
    return byDept[b].length - byDept[a].length || a.localeCompare(b);
  });
  // 同一部门一天最多 MAX_PER_DAY 台：特检院一天跑不了太多台，超过就拆成几批分到不同日期
  const MAX_PER_DAY = 5;
  const batches = [];
  depts.forEach(function(dep) {
    const list = byDept[dep];
    for (let i = 0; i < list.length; i += MAX_PER_DAY) {
      batches.push({ department: dep, label: dep + (list.length > MAX_PER_DAY ? '（第' + (i / MAX_PER_DAY + 1) + '批）' : ''), devices: list.slice(i, i + MAX_PER_DAY) });
    }
  });
  const days = _suggestDays(year, month, batches.length, loads);
  return batches.map(function(b, i) {
    const day = days[i] || days[days.length - 1] || 1;
    return { idx: i, department: b.department, label: b.label, devices: b.devices, day: day, load: loads[day] || 0, suggested: true };
  });
}

function renderInspectionPlan(month, year) {
  if (year) inspectionPlanYear = year;
  if (month) inspectionPlanMonth = month;
  const container = document.getElementById('inspectionPlanContainer');
  if (!container) return;
  year = inspectionPlanYear;
  const days = new Date(year, inspectionPlanMonth, 0).getDate();
  const firstWeekday = new Date(year, inspectionPlanMonth - 1, 1).getDay();
  const confirmed = DataManager.devices.filter(d => d.annual_inspection_manual === true && (d.annual_inspection_date || '').startsWith(year + '-' + String(inspectionPlanMonth).padStart(2, '0')));
  const suggestions = getInspectionSuggestions(year, inspectionPlanMonth);
  const suggestionsByDay = {};
  suggestions.forEach(g => { if (!suggestionsByDay[g.day]) suggestionsByDay[g.day] = []; suggestionsByDay[g.day].push(g); });
  const confirmedByDay = {};
  confirmed.forEach(d => { const day = Number(d.annual_inspection_date.slice(-2)); if (!confirmedByDay[day]) confirmedByDay[day] = []; confirmedByDay[day].push(d); });
  const maintenanceScheduleByDay = getMaintenanceScheduleByDay(year, inspectionPlanMonth);
  const maintenanceLoads = {};
  const maintenanceByDay = {};
  Object.keys(maintenanceScheduleByDay).forEach(function(day) {
    maintenanceLoads[day] = maintenanceScheduleByDay[day].total;
    maintenanceByDay[day] = maintenanceScheduleByDay[day].devices;
  });
  let html = '<div class="inspection-toolbar"><div class="month-tabs">';
  // 滚动 12 个月（本月起），只写「X月」：12月后面直接接 1月、2月…顺序连续，不会弄错年份
  inspectionMonths().forEach(function (ym) {
    const _active = (ym.year === inspectionPlanYear && ym.month === inspectionPlanMonth);
    html += '<div class="month-tab' + (_active ? ' active' : '') + '" onclick="renderInspectionPlan(' + ym.month + ',' + ym.year + ')">' + ym.month + '月</div>';
  });
  // 当前是哪一年只在概要行里标明一处，月份标签保持干净
  html += '</div><div class="inspection-summary">' + inspectionPlanYear + '年' + inspectionPlanMonth + '月 · 建议 ' + suggestions.reduce((n, g) => n + g.devices.length, 0) + ' 台 ｜ 已确认 ' + confirmed.length + ' 台</div></div>';
  html += '<div class="inspection-legend"><span class="inspection-dot suggestion"></span>约检建议（未确认） <span class="inspection-dot confirmed"></span>已确认年审 <span class="inspection-dot load"></span>括号内为当日维保量</div>';
  html += '<div class="inspection-hint">维保e站 只给到月份，建议按机电部门分散到当月各周工作日（避开周末与维保高峰）；定期检验 / 自行检测均需特检院到场，最终日期以特检院通知为准，点日期确认后才进维保日历。</div>';
  html += '<div class="calendar-grid inspection-grid">';
  ['日','一','二','三','四','五','六'].forEach(w => html += '<div class="cal-weekday">周' + w + '</div>');
  for (let i = 0; i < firstWeekday; i++) html += '<div class="cal-day empty"></div>';
  for (let day = 1; day <= days; day++) {
    const dateStr = year + '-' + String(inspectionPlanMonth).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    const groups = suggestionsByDay[day] || [];
    const fixed = confirmedByDay[day] || [];
    const load = maintenanceLoads[day];
    const maintDevices = maintenanceByDay[day] || [];
    const districtCounts = {};
    maintDevices.forEach(function(d) {
      const district = d.district || '未分区';
      districtCounts[district] = (districtCounts[district] || 0) + 1;
    });
    const districtText = Object.keys(districtCounts).sort(function(a, b) { return districtCounts[b] - districtCounts[a] || a.localeCompare(b); })
      .map(function(district) { return district + ' ' + districtCounts[district] + '台'; }).join('、');
    const suggestedCount = groups.reduce((total, g) => total + g.devices.length, 0);
    const confirmedCount = fixed.length;
    const hasContent = maintDevices.length || suggestedCount || confirmedCount;
    html += '<div class="cal-day inspection-day ' + (hasContent ? 'has-plan' : '') + '" onclick="showInspectionDayDetail(\'' + dateStr + '\')"><div class="day-num">' + day + '</div>';
    if (load > 0) html += '<div class="inspection-load">维保 ' + load + ' 台</div>';
    if (districtText) html += '<div class="inspection-districts" title="当天维保地区：' + escapeHtml(districtText) + '">' + escapeHtml(districtText) + '</div>';
    if (suggestedCount) html += '<div class="inspection-summary-chip suggestion">年审建议 ' + suggestedCount + ' 台</div>';
    if (confirmedCount) html += '<div class="inspection-summary-chip confirmed">年审确认 ' + confirmedCount + ' 台</div>';
    html += '</div>';
  }
  html += '</div>';
  if (!suggestions.length && !confirmed.length) html += '<p class="empty-plan">本月没有年审参考或已确认计划。</p>';
  container.innerHTML = html;
}

function showInspectionDayDetail(dateStr) {
  _inspDetailDate = dateStr;
  const date = new Date(dateStr + 'T00:00:00');
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  // 与首页维保日历弹窗使用同一份排期中的设备清单
  const scheduleDay = _scheduleForYear(year).find(function(entry) { return entry.date === dateStr; });
  const maintDevices = scheduleDay ? (scheduleDay.devices || []) : [];
  const confirmed = DataManager.devices.filter(d => d.annual_inspection_manual === true && d.annual_inspection_date === dateStr);
  const suggestionGroups = getInspectionSuggestions(year, month).filter(g => g.day === day);
  const overlay = document.getElementById('adminInspectionOverlay');
  const title = document.getElementById('adminInspectionTitle');
  const body = document.getElementById('adminInspectionBody');
  const weekdays = ['周日','周一','周二','周三','周四','周五','周六'];
  title.textContent = year + '年' + month + '月' + day + '日 ' + weekdays[date.getDay()] + ' · 年审与维保安排';
  let html = '';
  html += '<section class="inspection-detail-section maint"><h4>当日维保设备（' + maintDevices.length + ' 台）</h4>';
  if (maintDevices.length) {
    html += '<table class="data-table"><thead><tr><th>使用单位</th><th>注册代码</th><th>区域</th><th>地址</th></tr></thead><tbody>';
    maintDevices.forEach(d => { html += '<tr><td>' + escapeHtml(d.unit_name || '-') + '</td><td style="font-size:12px">' + escapeHtml(d.reg_code || '-') + '</td><td>' + escapeHtml(d.district || '-') + '</td><td style="font-size:12px">' + escapeHtml(d.address || '-') + '</td></tr>'; });
    html += '</tbody></table>';
  } else html += '<p class="inspection-empty">当天没有维保项目，可优先安排年审。</p>';
  html += '</section>';
  html += '<section class="inspection-detail-section suggestion"><h4>约检建议（' + suggestionGroups.reduce((n,g) => n + g.devices.length, 0) + ' 台）</h4>';
  if (suggestionGroups.length) {
    suggestionGroups.forEach(g => {
      html += '<div class="inspection-group-detail"><div class="inspection-group-head"><b>' + escapeHtml(g.label || g.department) + '</b><span>建议 ' + month + '月' + day + '日约检 · ' + g.devices.length + ' 台</span></div>';
      html += '<table class="data-table"><thead><tr><th style="width:34px">选</th><th>使用单位</th><th>注册代码</th><th>区域</th><th>年审类型</th><th>e站参考月份</th><th style="width:70px">单独报</th></tr></thead><tbody>';
      g.devices.forEach(d => {
        html += '<tr><td><input type="checkbox" class="insp-sel-cb" data-group="' + g.idx + '" data-code="' + escapeHtml(d.reg_code || '') + '" /></td>' +
          '<td>' + escapeHtml(d.unit_name || '-') + '</td><td style="font-size:12px">' + escapeHtml(d.reg_code || '-') + '</td><td>' + escapeHtml(d.district || '-') + '</td><td><span class="inspection-type ' + (d.annual_inspection_type === '自行检测' ? 'self' : '') + '">' + escapeHtml(d.annual_inspection_type || '未分类') + '</span></td><td>' + escapeHtml((d.annual_inspection_date || '').slice(0, 7) || '-') + '</td>' +
          '<td><button class="btn btn-warning btn-sm" onclick="reportSingleSuggestion(' + g.idx + ',' + month + ',\'' + (d.reg_code || '') + '\',' + g.day + ')">单独报</button></td></tr>';
      });
      html += '</tbody></table><div class="inspection-group-actions">' +
        '<button class="btn btn-primary" onclick="acceptInspectionSuggestion(' + g.idx + ',' + month + ')">同意此建议（全部 ' + g.devices.length + ' 台）</button>' +
        '<button class="btn btn-primary" onclick="acceptSelectedSuggestion(' + g.idx + ',' + month + ')">仅确认勾选</button>' +
        '<button class="btn btn-warning" onclick="changeSelectedSuggestionDate(' + g.idx + ',' + month + ',' + g.day + ')">勾选改日期</button>' +
        '<button class="btn btn-warning" onclick="changeSuggestionDate(' + g.idx + ',' + month + ',' + g.day + ')">全批改日期</button></div></div>';
    });
    html += '<p class="inspection-empty">可勾选部分设备单独确认或单独改日期，「单独报」用于同批里某一台要分开约检；维保e站 只精确到月份，以上建议日按部门分散到各周工作日，定期检验 / 自行检测都需特检院到场，确认后请以特检院通知为准。</p>';
  } else html += '<p class="inspection-empty">当天没有待确认的约检建议。</p>';
  html += '</section>';
  html += '<section class="inspection-detail-section confirmed"><h4>已确认年审（' + confirmed.length + ' 台）</h4>';
  if (confirmed.length) {
    html += '<table class="data-table"><thead><tr><th>使用单位</th><th>注册代码</th><th>区域</th><th>年审类型</th><th>操作</th></tr></thead><tbody>';
    confirmed.forEach(d => { html += '<tr><td>' + escapeHtml(d.unit_name || '-') + '</td><td style="font-size:12px">' + escapeHtml(d.reg_code || '-') + '</td><td>' + escapeHtml(d.district || '-') + '</td><td><span class="inspection-type ' + (d.annual_inspection_type === '自行检测' ? 'self' : '') + '">' + escapeHtml(d.annual_inspection_type || '未分类') + '</span></td><td><button class="btn btn-warning btn-sm" onclick="changeConfirmedInspection(\'' + d.reg_code + '\',\'' + dateStr + '\')">改期</button></td></tr>'; });
    html += '</tbody></table>';
  } else html += '<p class="inspection-empty">当天没有已确认的年审计划。</p>';
  html += '</section>';
  body.innerHTML = html;
  overlay.classList.add('show');
}

let _inspDetailDate = '';

function closeInspectionDetail() { document.getElementById('adminInspectionOverlay').classList.remove('show'); }

/** 年审日期变更后统一重绘：日历 + 设备表 + 当前打开的详情弹窗。
 *  以前只在云端返回后重绘日历，弹窗内容不刷新，看起来像「还是只有建议」。 */
function refreshInspectionViews(month, year) {
  // 改到别的月份时，日历跟着切到新日期所在月；否则用户会以为「日历没同步」
  if (month && year && (year !== inspectionPlanYear || month !== inspectionPlanMonth)) {
    inspectionPlanMonth = month;
    inspectionPlanYear = year;
    closeInspectionDetail();
  }
  if (typeof renderInspectionPlan === 'function') renderInspectionPlan();
  if (typeof renderDeviceTable === 'function') renderDeviceTable();
  const overlay = document.getElementById('adminInspectionOverlay');
  if (_inspDetailDate && overlay && overlay.classList.contains('show') && typeof showInspectionDayDetail === 'function') {
    showInspectionDayDetail(_inspDetailDate);
  }
}

function applyInspectionDates(devices, dateStr, label) {
  devices.forEach(d => { d.annual_inspection_date = dateStr; d.annual_inspection_manual = true; });
  DataManager.regenerateSchedule();   // 失效排期缓存，日历立即拿到新日期
  DataManager.save(false);            // 只写本地；云端统一在下面同步一次，避免双写
  OperationLog.add('确认年审计划', label, devices.length + ' 台确认至 ' + dateStr);
  refreshInspectionViews(Number(dateStr.slice(5, 7)), Number(dateStr.slice(0, 4)));
  DataManager.cloudSave().then(ok => {
    showToast(ok ? '已确认 ' + devices.length + ' 台年审：' + dateStr + '（已同步云端）' : '本地已保存，云端同步失败', ok ? 'success' : 'warning');
    if (!ok) refreshInspectionViews();   // 云端冲突回滚后重绘，避免界面与云端不一致
  }).catch(() => { showToast('本地已保存，云端同步失败', 'warning'); });
}

/** 取某组建议里被勾选的设备（勾选框带 data-group，避免同一天多组串台） */
function _checkedSuggestionDevices(idx, month) {
  const group = getInspectionSuggestions(inspectionPlanYear, month).find(g => g.idx === idx);
  if (!group) return { group: null, devices: [] };
  const codes = {};
  document.querySelectorAll('#adminInspectionBody .insp-sel-cb[data-group="' + idx + '"]:checked').forEach(b => { codes[b.dataset.code] = true; });
  return { group: group, devices: group.devices.filter(d => codes[d.reg_code]) };
}

function _promptInspectionDate(defaultDay, month) {
  const d = prompt('请输入年审日期（YYYY-MM-DD）', inspectionPlanYear + '-' + String(month).padStart(2, '0') + '-' + String(defaultDay).padStart(2, '0'));
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return d;
}

/** 只确认勾选的几台，同批其余仍保留为建议 */
function acceptSelectedSuggestion(idx, month) {
  const sel = _checkedSuggestionDevices(idx, month);
  if (!sel.devices.length) return showToast('请先勾选要确认的设备', 'warning');
  const dateStr = inspectionPlanYear + '-' + String(month).padStart(2, '0') + '-' + String(sel.group.day).padStart(2, '0');
  if (!confirm('确认将勾选的 ' + sel.devices.length + ' 台（' + (sel.group.label || sel.group.department) + '）约检在 ' + dateStr + '？\n其余未勾选设备仍保留为建议。')) return;
  applyInspectionDates(sel.devices, dateStr, (sel.group.label || sel.group.department) + '（部分确认）');
}

/** 勾选的设备改到别的日期（例如七部里有一台要分开报） */
function changeSelectedSuggestionDate(idx, month, defaultDay) {
  const sel = _checkedSuggestionDevices(idx, month);
  if (!sel.devices.length) return showToast('请先勾选要改日期的设备', 'warning');
  const dateStr = _promptInspectionDate(defaultDay, month);
  if (!dateStr) return;
  if (!confirm('确认将勾选的 ' + sel.devices.length + ' 台安排在 ' + dateStr + '？其余设备仍保留为建议。')) return;
  applyInspectionDates(sel.devices, dateStr, (sel.group.label || sel.group.department) + '（部分改期）');
}

/** 行内「单独报」：同批里某一台单独约检到指定日期 */
function reportSingleSuggestion(idx, month, regCode, defaultDay) {
  const group = getInspectionSuggestions(inspectionPlanYear, month).find(g => g.idx === idx);
  const device = group ? group.devices.find(d => d.reg_code === regCode) : null;
  if (!device) return showToast('找不到该设备', 'warning');
  const dateStr = _promptInspectionDate(defaultDay, month);
  if (!dateStr) return;
  if (!confirm('将 ' + (device.unit_name || regCode) + ' 单独约检在 ' + dateStr + '？\n同批其余设备仍保留为建议。')) return;
  applyInspectionDates([device], dateStr, device.unit_name || regCode);
}

function acceptInspectionSuggestion(idx, month) {
  const groups = getInspectionSuggestions(inspectionPlanYear, month);
  const group = groups.find(g => g.idx === idx);
  if (!group) return showToast('没有可确认的建议', 'warning');
  const dateStr = inspectionPlanYear + '-' + String(month).padStart(2, '0') + '-' + String(group.day).padStart(2, '0');
  const label = group.label || group.department;
  if (!confirm('确认将 ' + label + ' 的 ' + group.devices.length + ' 台设备约检在 ' + dateStr + ' 吗？\n（建议日按部门分散排，仍需提前与特检院预约；确认后将显示在维保日历）')) return;
  applyInspectionDates(group.devices, dateStr, label);
}

function changeSuggestionDate(idx, month, defaultDay) {
  const dateStr = prompt('请输入新的年审日期（YYYY-MM-DD）', inspectionPlanYear + '-' + String(month).padStart(2, '0') + '-' + String(defaultDay).padStart(2, '0'));
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
  const group = getInspectionSuggestions(inspectionPlanYear, month).find(g => g.idx === idx);
  const label = group ? (group.label || group.department) : '该批设备';
  if (group && confirm('确认将 ' + label + ' 的 ' + group.devices.length + ' 台设备安排在 ' + dateStr + '？')) applyInspectionDates(group.devices, dateStr, label + '（改期）');
}

function changeConfirmedInspection(regCode, currentDate) {
  const newDate = prompt('请输入新的确认年审日期（YYYY-MM-DD）', currentDate);
  if (!newDate || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
  const device = DataManager.devices.find(d => d.reg_code === regCode);
  if (device && confirm('确认将 ' + (device.unit_name || regCode) + ' 改期到 ' + newDate + '？')) applyInspectionDates([device], newDate, device.unit_name || regCode);
}

// ===== 年审安排分享表（发给同事） =====
let _shareYear = 0, _shareMonth = 0;

function getConfirmedInspectionsByMonth(year, month) {
  const prefix = year + '-' + String(month).padStart(2, '0');
  return DataManager.devices.filter(d => d.annual_inspection_manual === true && String(d.annual_inspection_date || '').startsWith(prefix));
}

function openShareInspection() {
  const year = inspectionPlanYear;
  const month = inspectionPlanMonth;
  _shareYear = year; _shareMonth = month;
  const card = document.getElementById('shareInspectionCard');
  const confirmed = getConfirmedInspectionsByMonth(year, month);
  confirmed.sort((a, b) => String(a.annual_inspection_date).localeCompare(String(b.annual_inspection_date)));
  if (!confirmed.length) {
    card.innerHTML = '<div class="share-empty">本月（' + year + '年' + month + '月）还没有已确认的年审安排。<br>请在日历中确认年审后再生成分享表。</div>';
  } else {
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const byDay = {};
    confirmed.forEach(d => { const k = d.annual_inspection_date; (byDay[k] = byDay[k] || []).push(d); });
    const now = new Date();
    const pad = x => String(x).padStart(2, '0');
    const genTime = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
    let html = '';
    html += '<div class="sc-head"><h2>顺安达电梯 · ' + year + '年' + month + '月年审安排</h2><div class="sc-sub">已确认年审计划（定期检验 / 自行检测）</div></div>';
    html += '<div class="sc-meta"><span>共 <b>' + confirmed.length + '</b> 台</span><span>分布在 <b>' + Object.keys(byDay).length + '</b> 天</span><span>生成时间：' + genTime + '</span></div>';
    html += '<div class="sc-body">';
    Object.keys(byDay).sort().forEach(day => {
      const dt = new Date(day + 'T00:00:00');
      const list = byDay[day];
      html += '<div class="sc-day"><div class="sc-day-head"><span class="d">' + month + '月' + dt.getDate() + '日</span><span class="w">' + weekdays[dt.getDay()] + '</span><span class="n">' + list.length + ' 台</span></div>';
      html += '<table class="sc-tbl"><thead><tr><th>使用单位</th><th>注册代码</th><th>区域</th><th>类型</th><th>负责部门</th></tr></thead><tbody>';
      list.forEach(d => {
        const isSelf = d.annual_inspection_type === '自行检测';
        const typeText = d.annual_inspection_type || '未分类';
        const dept = getInspectionDepartment(d);
        html += '<tr><td>' + escapeHtml(d.unit_name || '-') + '</td><td style="font-size:11px;color:#666">' + escapeHtml(d.reg_code || '-') + '</td><td>' + escapeHtml(d.district || '-') + '</td><td><span class="sc-type ' + (isSelf ? 'self' : '') + '">' + escapeHtml(typeText) + '</span></td><td>' + escapeHtml(dept) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    });
    html += '</div>';
    html += '<div class="sc-foot">顺安达电梯维保管理系统 · 仅供内部安排参考，请以特检院通知为准</div>';
    card.innerHTML = html;
  }
  document.getElementById('shareInspectionOverlay').classList.add('show');
}

function closeShareInspection() {
  document.getElementById('shareInspectionOverlay').classList.remove('show');
}

function downloadShareImage() {
  const card = document.getElementById('shareInspectionCard');
  if (typeof html2canvas !== 'function') {
    showToast('图片组件未加载，请改用“打印 / 存为PDF”', 'warning');
    return;
  }
  showToast('正在生成图片...', 'info');
  html2canvas(card, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false }).then(canvas => {
    const link = document.createElement('a');
    link.download = '年审安排_' + _shareYear + String(_shareMonth).padStart(2, '0') + '.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
    showToast('图片已生成，保存后可发给同事', 'success');
  }).catch(e => {
    showToast('生成失败：' + e.message + '，请改用打印', 'error');
  });
}

function printShareCard() {
  const card = document.getElementById('shareInspectionCard');
  const w = window.open('', '_blank');
  if (!w) { showToast('浏览器拦截了打印窗口，请允许弹窗后重试', 'warning'); return; }
  w.document.write('<html><head><meta charset="utf-8"><title>年审安排表</title><style>' +
    'body{margin:0;font-family:-apple-system,"Microsoft YaHei",sans-serif;}' +
    '.share-card{width:760px;max-width:100%;color:#2c3e50;}' +
    '.sc-head{background:#1f6fb2;color:#fff;padding:18px 22px;}.sc-head h2{margin:0;font-size:20px;}.sc-sub{margin-top:4px;font-size:13px;opacity:.92;}' +
    '.sc-meta{display:flex;gap:18px;flex-wrap:wrap;padding:12px 22px;background:#f3f8fc;border-bottom:1px solid #e3ebf2;font-size:13px;color:#3a4a57;}.sc-meta b{color:#1f6fb2;}' +
    '.sc-body{padding:8px 22px 18px;}.sc-day{margin-top:16px;}' +
    '.sc-day-head{display:flex;align-items:baseline;gap:10px;border-left:4px solid #1f6fb2;padding-left:10px;margin-bottom:8px;}.sc-day-head .d{font-size:17px;font-weight:700;}.sc-day-head .w{font-size:13px;color:#7f8c8d;}.sc-day-head .n{margin-left:auto;font-size:12px;color:#1f6fb2;background:#e7f2fb;border-radius:10px;padding:2px 10px;}' +
    'table.sc-tbl{width:100%;border-collapse:collapse;font-size:12.5px;}.sc-tbl th{background:#eef4f9;color:#5a6b78;text-align:left;padding:7px 8px;border-bottom:2px solid #d7e3ee;}.sc-tbl td{padding:7px 8px;border-bottom:1px solid #eef1f4;}' +
    '.sc-type{display:inline-block;padding:1px 7px;border-radius:4px;font-size:11px;background:#e8f4ff;color:#236a9a;}.sc-type.self{background:#f2eafb;color:#7545a5;}' +
    '.sc-foot{padding:12px 22px;color:#9aa7b1;font-size:11px;border-top:1px solid #eef1f4;}' +
    '@media print{body{margin:0}}' +
    '</style></head><body>' + card.outerHTML + '</body></html>');
  w.document.close();
  setTimeout(() => { w.focus(); w.print(); }, 350);
}
