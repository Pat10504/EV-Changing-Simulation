const STORAGE_KEYS = { transformerMva: 'transformerMva', limitPercent: 'limitPercent', powerFactor: 'powerFactor' }
const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]))
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
let chartRows = []
let appendOrigin = null
let dayView = null
const socket = io()
let matlabMode = Boolean(window.location?.search && new URLSearchParams(window.location.search).get('mode') === 'matlab')
let matlabPlayback = null
let followingGrid = false
let isSimulationRunning = false
let lastIndex = -1
let commandPending = false
let timeSelectionPending = false
let availableTimes = []
let updatesSeen = 0
let circuitSnapshot = null
const shortcuts = { jump1230: '12:30', jump1835: '18:35', jump2055: '20:55' }

for (const [key, storageKey] of Object.entries(STORAGE_KEYS)) {
  ui[key].value = localStorage.getItem(storageKey) || ui[key].value
}
const loadChart = createLoadChart()
function redrawLoadLimit() {
  loadChart.draw()
  dayView?.redrawLimit()
}
ui.limitPercent.addEventListener('input', redrawLoadLimit)
ui.playButton.addEventListener('click', () => matlabMode ? matlabPlayback.start() : startSimulation())
ui.pauseButton.addEventListener('click', () => matlabMode ? matlabPlayback.action('pause') : sendSimulationCommand('/api/simulation/pause'))
ui.resetButton.addEventListener('click', () => matlabMode ? matlabPlayback.action('stop') : sendSimulationCommand('/api/simulation/reset'))
ui.startTime.addEventListener('change', () => { timeSelectionPending = true })
ui.seekButton.addEventListener('click', seekSelectedTime)
ui.openCircuitButton.addEventListener('click', async () => {
  if (isSimulationRunning || !circuitSnapshot || commandPending) return
  commandPending = true; updateControlAvailability()
  try {
    const response = await fetch('/api/circuit/experiments', { method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ charger_kw:50, time:circuitSnapshot.time, updated_at:circuitSnapshot.updatedAt }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.message)
    window.location.assign(`/circuit?id=${encodeURIComponent(result.id)}`)
  } catch (error) { showMessage(error.message) }
  finally { commandPending = false; updateControlAvailability() }
})
for (const [id, time] of Object.entries(shortcuts)) {
  ui[id].addEventListener('click', () => {
    ui.startTime.value = time
    timeSelectionPending = true
    if (matlabMode) matlabPlayback.selectEnd()
  })
}
for (const id of ['transformerMva', 'limitPercent', 'powerFactor', 'speed']) {
  ui[id].addEventListener('change', () => {
    if (!validateSettings()) return
    saveSettings()
    if (id !== 'speed') dayView?.load()
    if (matlabMode) return
    if (isSimulationRunning && followingGrid) startSimulation()
    else showMessage('ค่าที่เปลี่ยนจะใช้เมื่อเริ่มจำลองหรือคำนวณเฉพาะเวลา ผลที่แสดงอยู่เป็นผลของการตั้งค่ารอบก่อน', false)
  })
}
socket.on('connect', () => {
  ui.connectionState.textContent = 'เว็บเชื่อมต่อแล้ว'
  ui.connectionState.className = 'connection-label connected'
  return refreshState()
})
socket.on('disconnect', () => {
  ui.connectionState.textContent = 'เว็บขาดการเชื่อมต่อ'
  ui.connectionState.className = 'connection-label disconnected'
  if (!matlabMode) setRunning(false)
})
socket.on('simulation:update', data => {
  if (matlabMode) return
  updatesSeen++
  // Start/seek may come from another browser. Keep the daily overview on that run's settings.
  if (!followingGrid) { setRunning(Boolean(data.running)); return }
  if (dayView && Array.isArray(data.chartHistory) && data.transformer_kVA > 0) {
    ui.transformerMva.value = data.transformer_mva
    ui.powerFactor.value = data.power_factor
    ui.limitPercent.value = Number((data.load_limit_kVA * 100 / data.transformer_kVA).toFixed(8))
    dayView.load()
  }
  renderSimulationUpdate(data)
  setRunning(data.running ?? true)
})
socket.on('simulation:state', state => {
  if (matlabMode) {
    if (state.status === 'dataset_changed') { dayView?.invalidate(); return refreshState() }
    return
  }
  updatesSeen++
  setRunning(state.status === 'running')
  if (state.status === 'reset') { followingGrid = false; resetDisplay() }
  if (state.status === 'dataset_changed') { dayView?.invalidate(); resetDisplay(); return refreshState() }
})
async function refreshState() {
  const seen = updatesSeen
  try {
    const response = await fetch('/api/simulation/state')
    if (!response.ok) throw new Error('อ่านสถานะการจำลองไม่สำเร็จ')
    const state = await response.json()
    const selected = ui.startTime.value
    availableTimes = (state.availableTimes || []).filter(time => /^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    ui.startTime.innerHTML = availableTimes.length
      ? availableTimes.map(time => `<option value="${time}">${time}</option>`).join('')
      : '<option value="">ไม่มีข้อมูลเวลา</option>'
    ui.startTime.value = availableTimes.includes(selected) ? selected : availableTimes[0] || ''
    if (matlabMode) { matlabPlayback?.setTimes(); dayView?.load(); return }
    if (seen === updatesSeen) {
      if (followingGrid && (state.lastResult || state.running)) {
        ui.transformerMva.value = state.config.transformer_mva
        ui.limitPercent.value = state.config.limit_percent
        ui.powerFactor.value = state.config.power_factor
        if (Array.from(ui.speed.options).some(option => option.value === String(state.intervalMs))) {
          ui.speed.value = String(state.intervalMs)
        }
        if (state.lastResult) renderSimulationUpdate(state.lastResult)
      } else if (lastIndex >= 0) resetDisplay()
      setRunning(state.running)
    }
    dayView?.load()
    if (!availableTimes.length) showMessage('ยังไม่มีข้อมูลโหลดพร้อมจำลอง กรุณาตรวจข้อมูลที่หน้านำเข้าข้อมูล', false)
    updateControlAvailability()
  } catch (error) { showMessage(error.message) }
}
function validateSettings() {
  for (const id of ['transformerMva', 'limitPercent', 'powerFactor']) {
    if (!ui[id].reportValidity()) { ui[id].focus(); return false }
  }
  return true
}
function saveSettings() {
  for (const [key, storageKey] of Object.entries(STORAGE_KEYS)) localStorage.setItem(storageKey, ui[key].value)
}
function simulationOptions() {
  return { transformer_mva: Number(ui.transformerMva.value), limit_percent: Number(ui.limitPercent.value),
    power_factor: Number(ui.powerFactor.value), interval_ms: Number(ui.speed.value) }
}
async function startSimulation() {
  if (!validateSettings() || commandPending) return
  if (isSimulationRunning && !followingGrid) {
    followingGrid = true
    dayView?.setOverview(false)
    await refreshState()
    return
  }
  followingGrid = true
  dayView?.setOverview(false)
  saveSettings()
  const body = simulationOptions()
  if ((timeSelectionPending || lastIndex < 0) && ui.startTime.value) body.start_time = ui.startTime.value
  if (await sendSimulationCommand('/api/simulation/start', body)) {
    timeSelectionPending = false
    setRunning(true)
  }
}
async function seekSelectedTime() {
  if (!validateSettings() || commandPending || !ui.startTime.value) return
  followingGrid = true
  dayView?.setOverview(false)
  saveSettings()
  if (await sendSimulationCommand('/api/simulation/seek', { ...simulationOptions(), start_time: ui.startTime.value })) {
    timeSelectionPending = false
    setRunning(false)
  }
}
async function sendSimulationCommand(url, body = {}) {
  if (commandPending) return false
  commandPending = true
  updateControlAvailability()
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || 'ส่งคำสั่งไม่สำเร็จ')
    ui.dashboardMessage.hidden = true
    if (data.status === 'paused' || data.status === 'reset') setRunning(false)
    if (data.status === 'reset') { followingGrid = false; resetDisplay() }
    return true
  } catch (error) {
    showMessage(error.message || 'เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ')
    return false
  } finally {
    commandPending = false
    updateControlAvailability()
  }
}
function updateControlAvailability() {
  if (matlabMode) { matlabPlayback?.controls(); return }
  ui.openCircuitButton.disabled = commandPending || isSimulationRunning || Boolean(dayView?.pinned) || !circuitSnapshot?.charger_breakdown?.active_50kW?.active
  ui.playButton.disabled = commandPending || (isSimulationRunning && followingGrid) || availableTimes.length === 0
  ui.pauseButton.disabled = !followingGrid || !isSimulationRunning || commandPending
  ui.resetButton.disabled = commandPending || lastIndex < 0
  ui.seekButton.disabled = commandPending || availableTimes.length === 0
  ui.startTime.disabled = commandPending || availableTimes.length === 0
  for (const [id, time] of Object.entries(shortcuts)) ui[id].disabled = commandPending || !availableTimes.includes(time)
}
function setRunning(running) {
  isSimulationRunning = running
  ui.playLabel.textContent = running ? (followingGrid ? 'กำลังจำลอง' : 'ติดตามรอบที่กำลังรัน') : lastIndex >= 0 ? 'จำลองต่อ' : 'เริ่มจำลอง'
  ui.playbackState.textContent = running ? 'กำลังจำลอง' : lastIndex >= 0 || circuitSnapshot ? 'พักอยู่' : 'พร้อมเริ่ม'
  ui.playbackState.className = `playback-state${running ? ' playing' : ''}`
  updateControlAvailability()
}
function showMessage(message, error = true) {
  ui.dashboardMessage.textContent = message
  ui.dashboardMessage.className = `dashboard-message${error ? ' error' : ''}`
  ui.dashboardMessage.hidden = false
}
function renderSimulationUpdate(data) {
  circuitSnapshot = data
  updateControlAvailability()
  if (!matlabMode && !timeSelectionPending && availableTimes.includes(data.time)) ui.startTime.value = data.time
  ui.timeSlot.textContent = data.time
  ui.recordProgress.textContent = `ช่วงที่ ${data.index + 1} จาก ${data.totalRecords}`
  updateLoadChart(data)
  if (dayView) dayView.display()
  else renderAllocation(data)
}
function renderAllocation(data) {
  ui.totalLoad.textContent = `${formatNumber(data.total_load_kVA)} kVA`
  ui.totalPercent.textContent = `${formatNumber(data.total_load_percent)}% ของพิกัดหม้อแปลง`
  ui.controlledLoad.textContent = `${formatNumber(data.adjusted_total_load_kVA)} kVA`
  ui.controlledPercent.textContent = `${formatNumber(data.adjusted_total_load_percent)}% ของพิกัดหม้อแปลง`
  ui.baseLoad.textContent = `${formatNumber(data.base_load_kVA)} kVA`
  ui.basePercent.textContent = `${formatNumber(data.base_load_percent)}% ของพิกัดหม้อแปลง`
  ui.evBudget.textContent = `${formatNumber(data.ev_budget_kW)} kW`
  ui.limitLoad.textContent = `ขีดจำกัดรวม ${formatNumber(data.load_limit_kVA)} kVA`
  ui.evLoad.textContent = `${formatNumber(data.ev_load_kW)} kW`
  ui.initialReduction.textContent = `${formatNumber(data.initial_reduction_percent)}%`
  ui.initialRemaining.textContent = `${formatNumber(data.initial_remaining_percent)}%`
  ui.redistributedPower.textContent = `${formatNumber(data.redistribution_extra_kW)} kW รวม`
  ui.adjustedEvLoad.textContent = `${formatNumber(data.adjusted_ev_load_kW)} kW`
  ui.statusPill.hidden = false
  ui.statusPill.textContent = { NORMAL: 'ก่อนควบคุม: ปกติ', WARNING: 'ก่อนควบคุม: เฝ้าระวัง', OVERLOAD: 'ก่อนควบคุม: เกินขีดจำกัด' }[data.status]
  ui.statusPill.className = `status-pill ${data.status === 'OVERLOAD' ? 'overload' : data.status === 'WARNING' ? 'warning' : ''}`
  const limited = data.control_limited
  ui.controlOutcome.className = `control-indicator ${limited ? 'limited' : data.status === 'OVERLOAD' ? 'adjusted' : 'normal'}`
  ui.controlTitle.textContent = limited && data.ev_load_kW === 0 ? 'โหลดพื้นฐานเกินขีดจำกัด' : limited ? 'ถึงขั้นต่ำแล้ว แต่ยังเกินขีดจำกัด' : data.status === 'OVERLOAD' ? 'ปรับกำลังแล้ว · โหลดอยู่ในขีดจำกัด' : 'โหลดอยู่ในขีดจำกัด · จ่ายตามพิกัดได้'
  ui.controlDescription.textContent = limited && data.ev_load_kW === 0
    ? `โหลดพื้นฐานเกิน ${formatNumber(data.remaining_over_limit_kVA)} kVA แม้ไม่มี EV กำลังชาร์จ การลดกำลังตู้จึงแก้ส่วนเกินนี้ไม่ได้`
    : limited
    ? `ยังเกิน ${formatNumber(data.remaining_over_limit_kVA)} kVA (ต้องลดเพิ่ม ${formatNumber(data.unmet_reduction_kW)} kW) กำลังที่เหลือไม่พอสำหรับตู้ที่กำลังชาร์จ ระบบคงขั้นต่ำและรายงานส่วนที่ลดไม่ได้`
    : data.redistribution_applied
      ? `ตรึงตู้ที่ชนขั้นต่ำ แล้วกระจายไปลดตู้ที่ยังลดได้เพิ่ม ${formatNumber(data.redistribution_extra_kW)} kW รวม`
      : data.status === 'OVERLOAD'
        ? `ลดกำลัง ${formatNumber(data.initial_reduction_percent)}% เท่ากันทุกขนาด โดยยังไม่ชนขั้นต่ำ`
        : 'ไม่มีการลดกำลังชาร์จในช่วงเวลานี้'
  ui.allocationNote.textContent = data.below_minimum_rating
    ? 'พบตู้พิกัดต่ำกว่า 12 kW: ระบบไม่จัดสรรเกินพิกัด จึงไม่สามารถใช้ขั้นต่ำ 12 kW กับตู้กลุ่มนี้ได้'
    : '12 kW เป็นขั้นต่ำต่อตู้ที่กำลังชาร์จ เมื่อชนขั้นต่ำ เปอร์เซ็นต์ที่ลดสุดท้ายของแต่ละขนาดจะต่างกัน'
  const floorGroup = Object.values(data.charger_adjusted).find(group => group.active && group.minimum_limited && group.minimum_supported)
  if (floorGroup) {
    ui.allocationNote.textContent += ` · ตู้ ${formatNumber(floorGroup.original_kW)} kW จำนวน ${formatNumber(floorGroup.active)} ตู้ ได้รอบแรก ${formatNumber(floorGroup.proportional_power_kW)} kW/ตู้ จึงจัดสรรที่ขั้นต่ำ ${formatNumber(floorGroup.new_power_kW)} kW/ตู้`
  }
  renderChargerTable(data)
}
function renderChargerTable(data) {
  const rows = Object.entries(data.charger_breakdown || {}).sort((a, b) => a[1].size_kW - b[1].size_kW)
  const totalActive = rows.reduce((sum, [, c]) => sum + c.active, 0)
  ui.activeCount.textContent = `${totalActive} ตู้กำลังชาร์จ`
  if (!rows.length) { ui.chargerRows.innerHTML = '<tr><td colspan="8" class="empty-state">ไม่มีตู้ชาร์จในช่วงเวลานี้</td></tr>'; return }
  // All interpolated values are numeric calculation outputs or fixed labels.
  ui.chargerRows.innerHTML = rows.map(([key, c]) => {
    const a = data.charger_adjusted[key]
    const active = c.active > 0
    const note = !active ? 'ไม่มีรถชาร์จ' : !a.minimum_supported ? 'พิกัดต่ำกว่า 12 kW' : a.minimum_limited ? 'ถึงขั้นต่ำ 12 kW' : a.redistributed_extra_kW > 0 ? 'รับการลดเพิ่ม' : a.reduction_percent > 0 ? 'ลดตามสัดส่วน' : 'จ่ายตามพิกัด'
    const noteClass = active && (a.minimum_limited || !a.minimum_supported) ? 'floor' : ''
    const rowClass = !active ? 'inactive-row' : a.minimum_supported && a.minimum_limited ? 'at-minimum' : ''
    return `<tr class="${rowClass}">
      <th scope="row">${formatNumber(c.size_kW)} <small>kW</small></th>
      <td>${formatNumber(c.active)} <span class="muted">/ ${formatNumber(c.total_units)}</span></td>
      <td>${formatNumber(c.load_kW)}</td>
      <td class="${active && a.proportional_power_kW < a.min_power_kW ? 'below-floor' : ''}">${active ? formatNumber(a.proportional_power_kW) : '—'}</td>
      <td class="final-power">${active ? formatNumber(a.new_power_kW) : '—'}</td>
      <td>${active ? formatNumber(a.reduction_percent) + '%' : '—'}</td>
      <td>${active ? `<div class="remaining-value">${formatNumber(a.new_power_percent)}%<div class="power-meter"><span style="width:${Number(a.new_power_percent)}%"></span></div></div>` : '—'}</td>
      <td><span class="allocation-tag ${noteClass}">${note}</span></td></tr>`
  }).join('')
}
function loadPoints(data) {
  const [hour, minute] = data.time.split(':').map(Number)
  const x = hour * 60 + minute
  return [data.base_load_percent, data.adjusted_ev_load_kVA / data.transformer_kVA * 100,
    data.total_load_percent].map(y => ({ x, y }))
}
function appendChartRow(data) {
  chartRows.push(data)
  loadChart.data.labels.push(data.time)
  const values = loadPoints(data)
  loadChart.data.datasets.forEach((dataset, i) => dataset.data.push(values[i]))
}
function updateLoadChart(data) {
  let history = data.chartHistory
  if (Array.isArray(history) && Number.isInteger(data.runStartIndex)) {
    history = history.filter(row => row.index >= data.runStartIndex)
  }
  if (matlabMode && lastIndex >= 0 && data.index === lastIndex + 1) history = undefined
  if (Array.isArray(history)) {
    resetChart(false)
    history.forEach(appendChartRow)
  } else if (data.index <= lastIndex) resetChart(false)
  // A new Chart.js point normally starts at the baseline. Continue from the
  // visible endpoint instead, including the stacked EV load.
  const animate = !Array.isArray(history) && !reducedMotion && lastIndex >= 0
  appendOrigin = animate ? {
    index: loadChart.data.labels.length,
    points: loadChart.data.datasets.map((_dataset, i) => {
      const point = loadChart.getDatasetMeta(i).data.at(-1)
      return point ? { x: point.x, y: point.y } : null
    }),
  } : null
  lastIndex = data.index
  appendChartRow(data)
  while (loadChart.data.labels.length > 288) {
    chartRows.shift()
    loadChart.data.labels.shift()
    loadChart.data.datasets.forEach(dataset => dataset.data.shift())
  }
  ui.chartRange.textContent = `${loadChart.data.labels[0]} – ${data.time} · % พิกัด`
  // Bulk history/first points appear immediately; live updates grow from the tail.
  try { loadChart.update(animate ? undefined : 'none') }
  finally { appendOrigin = null }
}
function resetChart(redraw = true) {
  lastIndex = -1
  chartRows = []
  loadChart.data.labels = []
  loadChart.data.datasets.forEach(dataset => { dataset.data = [] })
  if (redraw) loadChart.update('none')
}
function resetDisplay() {
  circuitSnapshot = null
  updateControlAvailability()
  resetChart()
  dayView?.clearView()
  for (const id of ['totalLoad','controlledLoad','baseLoad']) ui[id].textContent = '0 kVA'
  for (const id of ['evBudget','evLoad','adjustedEvLoad']) ui[id].textContent = '0 kW'
  for (const id of ['initialReduction','initialRemaining']) ui[id].textContent = '0%'
  ui.redistributedPower.textContent = '0 kW รวม'
  ui.timeSlot.textContent = '--:--'
  ui.recordProgress.textContent = 'ยังไม่มีผลคำนวณ'
  for (const id of ['totalPercent','controlledPercent','basePercent']) ui[id].textContent = '0% ของพิกัดหม้อแปลง'
  ui.limitLoad.textContent = 'คำนวณจากขีดจำกัด − โหลดพื้นฐาน'
  ui.statusPill.hidden = true
  ui.statusPill.textContent = ''
  ui.statusPill.className = 'status-pill neutral'
  ui.controlOutcome.className = 'control-indicator waiting'
  ui.controlTitle.textContent = 'รอเริ่มจำลอง'
  ui.controlDescription.textContent = ''
  ui.chartRange.textContent = '% ของพิกัดหม้อแปลง'
  ui.startTime.value = availableTimes[0] || ''
  timeSelectionPending = false
  ui.activeCount.textContent = 'รอจำนวนตู้'
  ui.allocationNote.textContent = 'ถ้าผลรอบแรกต่ำกว่า 12 kW จะตรึงที่ขั้นต่ำ แล้วคำนวณสัดส่วนใหม่ให้ตู้กลุ่มที่เหลือ'
  ui.chargerRows.innerHTML = '<tr><td colspan="8" class="empty-state">กดเริ่มจำลองเพื่อดูผลจากข้อมูลโหลด</td></tr>'
  if (!matlabMode) setRunning(false)
}
function createLoadChart(canvas = ui.loadChart, rows = () => chartRows, live = true) {
  const limitColor = '#ff9e92'
  const limitDash = [8, 5]
  const limitGuide = {
    id: 'loadLimit',
    afterDatasetsDraw({ctx, chartArea, scales}) {
      const percent = Number(ui.limitPercent.value)
      if (!(percent >= 1 && percent <= 100)) return
      const y = scales.y.getPixelForValue(percent)
      ctx.save()
      ctx.strokeStyle = limitColor
      ctx.lineWidth = 2
      ctx.setLineDash(limitDash)
      ctx.beginPath()
      ctx.moveTo(chartArea.left, y)
      ctx.lineTo(chartArea.right, y)
      ctx.stroke()
      ctx.fillStyle = limitColor
      ctx.font = '600 12px system-ui, sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'bottom'
      ctx.fillText(percent + '%', chartArea.right - 4, y - 5)
      ctx.restore()
    },
  }
  const guide = {
    id: 'timeGuide',
    beforeInit(chart) {
      const modes = chart.constructor.Interaction.modes
      modes.loadRecord = (activeChart, event, options, finalPosition) => {
        const points = activeChart.getDatasetMeta(0).data
        if (!points.length || event.x < points[0].x - 5 || event.x > points.at(-1).x + 5) return []
        return modes.index(activeChart, event, options, finalPosition)
      }
    },
    beforeDatasetsUpdate(chart) {
      if (!live || !appendOrigin) return
      appendOrigin.points.forEach((origin, datasetIndex) => {
        const tail = chart.getDatasetMeta(datasetIndex).data[appendOrigin.index]
        if (origin && tail) Object.assign(tail, origin)
      })
    },
    afterDatasetsDraw(chart) {
      const selected = dayView?.time
      const index = selected ? chart.data.labels.indexOf(selected) : -1
      const point = chart.tooltip?.getActiveElements()?.[0]?.element
      if (index >= 0) {
        const x = chart.getDatasetMeta(1).data[index].x
        const { ctx, chartArea } = chart
        ctx.save()
        ctx.strokeStyle = 'rgba(248,251,232,.5)'
        ctx.setLineDash([2, 5])
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x, chartArea.top)
        ctx.lineTo(x, chartArea.bottom)
        ctx.stroke()
        const allocationPoint = chart.getDatasetMeta(1).data[index]
        if (allocationPoint && !point) {
          ctx.setLineDash([])
          ctx.beginPath()
          ctx.arc(allocationPoint.x, allocationPoint.y, 5, 0, 2 * Math.PI)
          ctx.fillStyle = '#edffdf'
          ctx.fill()
          ctx.strokeStyle = '#294635'
          ctx.lineWidth = 2
          ctx.stroke()
        }
        ctx.restore()
      }
      if (!point) return
      const { ctx, chartArea } = chart
      ctx.save()
      ctx.beginPath()
      ctx.setLineDash([3, 4])
      ctx.strokeStyle = '#a9c7c5'
      ctx.lineWidth = 1
      ctx.moveTo(point.x, chartArea.top)
      ctx.lineTo(point.x, chartArea.bottom)
      ctx.stroke()
      ctx.restore()
    },
  }
  return new Chart(canvas, {
    type: 'line', plugins: [limitGuide, guide],
    data: { labels: [], datasets: [
      { label: 'โหลดพื้นฐาน', data: [], borderColor: '#83befa', backgroundColor: 'rgba(115,178,246,.18)', fill: 'origin', stack: 'controlled' },
      { label: 'EV หลังควบคุม', data: [], borderColor: '#72edc1', backgroundColor: 'rgba(83,221,173,.21)', fill: '-1', stack: 'controlled' },
      { label: 'รวมก่อนควบคุม', data: [], borderColor: '#d7acff', backgroundColor: '#d7acff', borderDash: [4,3], fill: false, stack: 'before' },
    ] },
    options: {
      maintainAspectRatio: false, normalized: true,
      onClick(_event, points) {
        const time = rows()[points[0]?.index]?.time
        if (time) dayView?.select(time)
      },
      animation: reducedMotion || !live ? false : { duration: 150, easing: 'easeOutQuart' },
      interaction: { mode: 'loadRecord', axis: 'x', intersect: false },
      // Straight segments preserve the sampled values without inventing peaks.
      elements: { line: { borderWidth: 2.5, tension: 0 }, point: {
        radius: context => context.dataIndex === context.dataset.data.length - 1 ? 3 : 0,
        hoverRadius: 5, hitRadius: 12, borderWidth: 2, hoverBorderWidth: 2,
      } },
      plugins: {
        legend: { position: 'bottom', onClick() {}, labels: {
          generateLabels(chart) {
            const labels = chart.constructor.defaults.plugins.legend.labels.generateLabels(chart)
            labels.push({ text: 'ขีดจำกัดที่ตั้ง', strokeStyle: limitColor, fontColor: '#eff4e7' })
            return labels.map(item => ({
              ...item, pointStyle: 'circle', fillStyle: item.strokeStyle, lineWidth: 0, lineDash: [],
            }))
          },
          usePointStyle: true, boxWidth: 10, boxHeight: 10, padding: 14, color: '#eff4e7',
          font: { size: 11, family: 'system-ui, sans-serif' },
        } },
        tooltip: {
          backgroundColor: '#ffffff', titleColor: '#0f172a', bodyColor: '#334155', footerColor: '#047857',
          borderColor: '#d7e0eb', borderWidth: 1, cornerRadius: 10, padding: 14,
          titleMarginBottom: 10, bodySpacing: 8, footerMarginTop: 10, boxPadding: 5,
          titleFont: { size: 13, weight: 'bold', family: 'system-ui, sans-serif' },
          bodyFont: { size: 12, family: 'system-ui, sans-serif' },
          footerFont: { size: 12, weight: 'bold', family: 'system-ui, sans-serif' },
          callbacks: {
            title: items => `ค่าบนกราฟเวลา ${rows()[items[0]?.dataIndex]?.time || ''}`,
            label: context => {
              const kva = context.parsed.y / 100 * (rows()[context.dataIndex]?.transformer_kVA || 0)
              return ` ${context.dataset.label}: ${formatNumber(context.parsed.y)}% · ${formatNumber(kva)} kVA`
            },
            afterBody: items => {
              const row = rows()[items[0]?.dataIndex]
              if (!row) return ''
              return `เกณฑ์ของรอบนี้: ${formatNumber(100 * row.load_limit_kVA / row.transformer_kVA)}% · ${formatNumber(row.load_limit_kVA)} kVA`
            },
            footer: items => {
              const row = rows()[items[0]?.dataIndex]
              if (!row) return ''
              const total = row.base_load_percent + row.adjusted_ev_load_kVA / row.transformer_kVA * 100
              return `รวมหลังควบคุม: ${formatNumber(total)}%`
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear', min: 0, max: 1440,
          grid: { display: false }, border: { display: false },
          ticks: { stepSize: 360, autoSkip: false, maxRotation: 0, color: '#dfebdf',
            callback: minute => String(minute / 60).padStart(2, '0') + ':00',
          },
        },
        y: { position: 'right', min: 0, suggestedMax: 110, stacked: true, border: { display: false, dash: [3, 5] }, grid: { color: 'rgba(228,239,221,.22)' }, ticks: { color: '#dfebdf', padding: 10, callback: value => `${value}%` } },
      },
    },
  })
}
function formatNumber(value) { return Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }) }

ui[matlabMode ? 'matlabModeLink' : 'gridModeLink'].setAttribute?.('aria-current', 'page')
