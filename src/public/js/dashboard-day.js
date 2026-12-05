// Inspection is local to this tab. Selecting a point never changes the server cursor.
dayView = setupDayView()
function setupDayView() {
  let frames = []
  let pinned = new URLSearchParams(location.search).get('slot') || ''
  let displayedTime = ''
  let historyTime = ''
  let historyVersion = 0
  let overview = false
  let overviewChart
  let daySource = ''
  let optionTimes = ''
  let currentKey = ''
  let request = 0

  async function refreshHistory(force = false) {
    const time = ui.inspectTime.value
    if (!ui.slotHistory.open || !time || (!force && time === historyTime)) return
    historyTime = time
    const version = ++historyVersion
    ui.slotRuns.textContent = 'กำลังอ่านประวัติ ' + time
    try {
      const response = await fetch('/api/circuit/measurements?' + new URLSearchParams({time}))
      if (!response.ok) throw Error('อ่านประวัติไม่สำเร็จ')
      const runs = await response.json()
      if (version !== historyVersion) return
      ui.slotRuns.replaceChildren()
      if (!runs.length) ui.slotRuns.textContent = 'ยังไม่มีผลวัดที่บันทึกสำหรับ ' + time
      for (const run of runs) {
        const link = document.createElement('a')
        link.href = '/dashboard?' + new URLSearchParams({mode:'matlab', batch:run.id, slot:time})
        const date = new Date(run.created_at).toLocaleString('th-TH')
        link.textContent = date + ' · PF ' + run.config.power_factor + ' · เป้า ' + formatNumber(run.target_kW) +
          ' → วัด ' + formatNumber(run.measured_kW) + ' kW'
        ui.slotRuns.append(link)
      }
    } catch (error) { if (version === historyVersion) ui.slotRuns.textContent = error.message }
  }
  ui.slotHistory.addEventListener('toggle', () => refreshHistory(true))
  socket.on('circuit:updated', () => refreshHistory(true))
  function batchId() { return matlabMode ? matlabPlayback?.id : null }
  function select(time) {
    if (!time) return
    if (!overview && !chartRows.some(row => row.time === time)) setOverview(true)
    pinned = time
    if (!chartRows.find(row => row.time === time)?.charger_adjusted) load()
    display()
    updateControlAvailability()
  }
  function updateGauge(gauge, percent, overLimit) {
    gauge.querySelector('.dial-reading').textContent = formatNumber(percent) + '%'
    const arc = Math.max(0, Math.min(100, percent))
    gauge.querySelector('.dial-arc').setAttribute('stroke-dasharray', arc + ' 100')
    gauge.querySelector('.dial-needle').style.transform = 'rotate(' + (arc * 1.8) + 'deg)'
    gauge.classList.toggle('over-limit', overLimit)
    gauge.querySelector('.dial-alert').textContent = overLimit ? 'เกินขีดจำกัด' : ''
  }
  function display() {
    const visible = overview ? frames : chartRows
    const times = visible.map(row => row.time)
    const key = times.join(',')
    if (key !== optionTimes) {
      const lastTime = times.at(-1)
      if (optionTimes && key === optionTimes + ',' + lastTime) {
        ui.inspectTime.add(new Option(lastTime, lastTime))
      } else {
        ui.inspectTime.replaceChildren(...times.map(time => new Option(time, time)))
      }
      optionTimes = key
    }
    ui.readingTools.hidden = !times.length
    ui.inspectTime.disabled = !times.length
    ui.plotEmpty.hidden = overview ? Boolean(frames.length) : Boolean(chartRows.length)
    ui.plotEmpty.querySelector('strong').textContent = overview ? 'ภาพรวมทั้งวัน' : 'รอเริ่มจำลอง'
    ui.plotEmpty.querySelector('span').textContent = overview ? daySource : 'เลือกเวลา แล้วกด “เริ่มจำลอง” เพื่อดูโหลดบนกราฟ'
    ui.daySource.textContent = overview ? daySource : 'พื้นที่น้ำเงินและเขียวรวมกันคือโหลดหลังจัดสรร · เส้นประแดงคือขีดจำกัด'
    if (!visible.length) { ui.plotComparison.hidden = true; return }
    if (!times.includes(pinned)) pinned = ''
    const time = pinned || (times.includes(circuitSnapshot?.time) ? circuitSnapshot.time : times[0])
    const index = times.indexOf(time)
    const frame = !overview && time === circuitSnapshot?.time ? circuitSnapshot :
      visible[index]?.charger_adjusted ? visible[index] : frames.find(row => row.time === time)
    if (!frame) { ui.plotComparison.hidden = true; return }
    if (displayedTime !== frame.time) ui.detail.hidden = true
    displayedTime = frame.time
    ui.inspectTime.value = frame.time
    ui.previousSlot.disabled = index === 0
    ui.nextSlot.disabled = index === times.length - 1
    ui.followSlot.disabled = !pinned
    ui.reviewTitle.textContent = 'รายละเอียดเวลา ' + frame.time
    renderAllocation(frame)
    ui.comparisonTime.textContent = 'อ่านผลเวลา ' + frame.time
    ui.comparisonBefore.textContent = formatNumber(frame.total_load_percent) + '%'
    ui.comparisonAfter.textContent = formatNumber(frame.adjusted_total_load_percent) + '%'
    ui.comparisonLimit.textContent = formatNumber(100 * frame.load_limit_kVA / frame.transformer_kVA) + '%'
    ui.plotComparison.hidden = false
    updateGauge(ui.beforeGauge, frame.total_load_percent, frame.status === 'OVERLOAD')
    updateGauge(ui.afterGauge, frame.adjusted_total_load_percent, frame.remaining_over_limit_kVA > 0)
    ui.dialTime.textContent = frame.time
    const allocation = frame.charger_adjusted.active_50kW
    ui.slotTarget.textContent = allocation?.active ? formatNumber(allocation.new_power_kW) + ' kW' : 'ไม่มีรถชาร์จ'
    const row = matlabMode ? matlabPlayback?.rowAt(frame.time) : null
    ui.slotMeasured.textContent = row?.summary ? formatNumber(row.summary.power_kW) + ' kW' : 'รอผลวัด'
    ui.slotDetail.hidden = !row?.summary
    const states = {skipped:'ไม่มีรถชาร์จ',pending:'รอคิว',running:'กำลังคำนวณ',submitting:'กำลังส่งงาน',failed:'ทดลองล้มเหลว',cancelled:'ยกเลิกแล้ว'}
    ui.slotNote.textContent = row?.summary ? 'ผลวัดของชุดนี้ · คลาดเคลื่อน ' + formatNumber(row.summary.error_percent) + '%' :
      row ? states[row.status] || row.status : batchId() ? 'เวลานี้อยู่นอกชุดทดลอง' : matlabMode ? 'ยังไม่มีผลวัดของเวลานี้' : 'คลิกจุดบนกราฟเพื่ออ่านผลย้อนหลัง'
    refreshHistory()
    if (overview) overviewChart?.draw()
  }
  function clearView() {
    overview = false
    pinned = ''
    displayedTime = ''
    historyTime = ''
    historyVersion++
    optionTimes = ''
    ui.detail.hidden = true
    ui.slotRuns.replaceChildren()
    ui.inspectTime.disabled = ui.previousSlot.disabled = ui.nextSlot.disabled = ui.followSlot.disabled = true
    ui.slotDetail.hidden = true
    ui.inspectTime.replaceChildren(new Option('--:--', ''))
    updateGauge(ui.beforeGauge, 0, false)
    updateGauge(ui.afterGauge, 0, false)
    ui.slotTarget.textContent = ui.slotMeasured.textContent = '0 kW'
    ui.dialTime.textContent = 'รอผลจำลอง'
    ui.reviewTitle.textContent = 'รายละเอียดช่วงเวลา'
    ui.slotNote.textContent = 'คลิกจุดบนกราฟเพื่ออ่านผล'
    switchCanvas()
    display()
  }
  function invalidate() {
    request++
    currentKey = ''
    frames = []
    daySource = ''
    overviewChart?.destroy()
    overviewChart = null
    clearView()
  }
  function switchCanvas() {
    ui.liveCanvas.hidden = overview
    ui.dayCanvas.hidden = !overview
    ui.livePlot.setAttribute('aria-pressed', String(!overview))
    ui.dayPlot.setAttribute('aria-pressed', String(overview))
    ui.chartRange.hidden = overview
  }
  function drawOverview() {
    if (!overview) return
    overviewChart ??= createLoadChart(ui.overviewChart, () => frames, false)
    overviewChart.data.labels = frames.map(frame => frame.time)
    const values = frames.map(loadPoints)
    overviewChart.data.datasets.forEach((dataset, i) => { dataset.data = values.map(row => row[i]) })
    overviewChart.update('none')
  }
  function setOverview(next) {
    if (next === overview) return
    overview = next
    pinned = ''
    switchCanvas()
    if (next) {
      load()
      drawOverview()
    } else if (!circuitSnapshot) {
      const selected = ui.startTime.value, pending = timeSelectionPending, running = isSimulationRunning
      resetDisplay()
      if (!matlabMode) setRunning(running)
      ui.startTime.value = selected
      timeSelectionPending = pending
    }
    display()
    updateControlAvailability()
  }
  ui.livePlot.addEventListener('click', () => setOverview(false))
  ui.dayPlot.addEventListener('click', () => setOverview(true))
  async function load() {
    if (!overview && !pinned) return
    const id = batchId()
    const {interval_ms, ...config} = simulationOptions()
    const url = id ? '/api/circuit/batches/' + encodeURIComponent(id) + '/day' :
      '/api/simulation/day?' + new URLSearchParams(config)
    if (url === currentKey) return
    frames = []
    daySource = 'กำลังอ่านข้อมูลโหลดทั้งวัน…'
    drawOverview()
    display()
    const version = ++request
    currentKey = url
    try {
      const response = await fetch(url)
      if (!response.ok) throw Error('โหลดภาพรวมรายวันไม่สำเร็จ')
      const day = await response.json()
      if (version !== request) return
      frames = day.frames
      const sources = { saved:'ข้อมูลรายวันที่บันทึกพร้อมชุดทดลอง', current:'ข้อมูลโหลดรายวันจาก Supabase',
        mixed:'ช่วงทดลองจากประวัติ · เวลานอกชุดใช้โหลดปัจจุบันกับค่าตั้งของชุดเดิม', saved_slots:'มีเฉพาะช่วงเวลาที่บันทึกไว้' }
      daySource = (sources[day.source] || '') + ' · ' + frames.length + ' แถว'
      drawOverview()
      display()
    } catch (error) {
      if (version === request) { currentKey = ''; daySource = error.message; display() }
    }
  }
  ui.inspectTime.addEventListener('change', () => select(ui.inspectTime.value))
  for (const [button, offset] of [[ui.previousSlot,-1],[ui.nextSlot,1]]) {
    button.addEventListener('click', () => select(ui.inspectTime.options[ui.inspectTime.selectedIndex + offset]?.value))
  }
  ui.followSlot.addEventListener('click', () => { pinned = ''; display(); updateControlAvailability() })
  ui.slotDetail.addEventListener('click', () => matlabPlayback?.openDetail(ui.inspectTime.value))
  return { load, select, display, invalidate, clearView, setOverview,
    redrawLimit() { if (overview) overviewChart?.draw() },
    get time() { return ui.inspectTime.value }, get pinned() { return pinned } }
}
