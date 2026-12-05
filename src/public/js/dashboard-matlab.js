matlabPlayback = setupMatlabPlayback()
matlabPlayback.showMode()
dayView.load()

function setupMatlabPlayback() {
  const el = ui
  const query = new URLSearchParams(window.location.search)
  let batchId = query.get('batch')
  let batch = null, busy = false, loading = false, reload = false, selectedFrame = ''
  let comparison = null, signature = '', detailCharts = [], detailRequest = 0
  const number = value => value == null ? '—' : Number(value).toLocaleString('en-US',{maximumFractionDigits:2})
  const labels = {ready:'พร้อมเริ่ม',running:'กำลังรัน',submitting:'กำลังส่ง',pausing:'รอพักหลังจบรอบ',stopping:'รอหยุดหลังจบรอบ',paused:'พักอยู่',complete:'ครบแล้ว',completed_with_errors:'ครบแล้ว · มีรอบล้มเหลว',stopped:'หยุดแล้ว',pending:'รอคิว',skipped:'ไม่มีรถชาร์จ',failed:'ล้มเหลว',cancelled:'ไม่ได้รัน'}
  async function api(path, options) {
    const response = await fetch(`/api/circuit${path}`, {...options,signal:AbortSignal.timeout(15000)})
    const data = await response.json()
    if (!response.ok) throw new Error(data.message || 'โหลดข้อมูลไม่สำเร็จ')
    return data
  }
  const post = body => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  function chart(canvas, data, xOptions = {}) {
    return new Chart(canvas, {
      type: 'line', data,
      options: {
        responsive: true, maintainAspectRatio: false,
        animation: reducedMotion ? false : { duration: 200, easing: 'easeOutQuart' },
        color: '#405d51', interaction: { mode: 'index', intersect: false },
        elements: { line: { borderWidth: 2.5, tension: 0 }, point: { radius: 3, hoverRadius: 5 } },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 0, maxTicksLimit: 7 }, title: { display: true, text: 'เวลาโหลด' }, ...xOptions },
          y: { grid: { color: '#dbe6de' }, title: { display: true, text: 'kW' } },
        },
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 18, boxHeight: 4, padding: 13 } },
          tooltip: { backgroundColor: '#163a31', cornerRadius: 10, padding: 10 },
        },
      },
    })
  }
  let owner = null, queueKnown = false, queueVersion = 0
  async function refreshQueue() {
    const version = ++queueVersion
    try {
      const result = await api('/active-batch')
      if (version !== queueVersion) return
      owner = result.batch
      queueKnown = true
    } catch {
      if (version !== queueVersion) return
      queueKnown = false
    }
    if (matlabMode) controls()
  }
  function describeQueue() {
    el.activeBatchLink.hidden = !owner || owner.id === batchId || !queueKnown
    if (!el.activeBatchLink.hidden) el.activeBatchLink.href = '/dashboard?mode=matlab&batch=' + encodeURIComponent(owner.id)
    if (!queueKnown) return 'กำลังตรวจสอบว่าชุดใดใช้ MATLAB'
    if (!owner) return 'ไม่มีชุดทดลองกำลังใช้ MATLAB'
    const activity = { paused:'พักเพื่อตรวจงานเดิม', stopping:'กำลังหยุดหลังจบแถว', pausing:'กำลังพักหลังจบแถว' }[owner.status] || 'กำลังประมวลผล'
    return `${activity} ${owner.time} · ชุด ${owner.start}–${owner.end} · ${owner.id.slice(0,8)}`
  }
  function controls() {
    const state = batch?.status
    const otherOwner = owner && owner.id !== batchId
    el.engineText.textContent = describeQueue()
    el.viewContext.textContent = batch ? `ชุดที่เปิด ${batch.rows[0].time}–${batch.rows.at(-1).time} · ${batch.id.slice(0,8)}` : 'ตั้งค่าชุดทดลองใหม่'
    el.transportHint.textContent = otherOwner && queueKnown ? 'เปิดชุดที่ใช้ MATLAB เพื่อพักหรือหยุดชุดนั้น' :
      state === 'pausing' ? 'รอผลแถวนี้แล้วพัก กดจำลองต่อได้' :
      state === 'stopping' ? 'รอผลแถวนี้แล้วหยุด แถวที่ยังไม่เริ่มจะถูกยกเลิก' :
      state === 'paused' ? 'กดจำลองต่อเพื่อทำงานที่ค้างไว้' :
      ['complete','completed_with_errors','stopped'].includes(state) ? 'เปิดกราฟย้อนหลัง หรือกดชุดใหม่เพื่อเลือกเวลาอีกครั้ง' :
      state === 'running' ? 'พักและหยุดมีผลหลังเก็บผลของแถวปัจจุบัน' : 'เริ่มจำลองเพื่อส่งคำสั่งให้ตู้ 50 kW ทีละช่วงเวลา'
    el.latestGraph.hidden = !batch?.rows.some(row => row.summary)
    el.newBatchButton.hidden = !matlabMode || !batchId
    el.newBatchButton.disabled = busy
    const locked = busy || Boolean(batchId)
    for (const id of ['startTime','endTime','referenceVoltage','initialSoc','duration','transformerMva','limitPercent','powerFactor']) el[id].disabled = locked
    for (const [id,time] of Object.entries(shortcuts)) el[id].disabled = locked || !availableTimes.includes(time)
    el.playButton.disabled = busy || !queueKnown || Boolean(otherOwner) || (batchId ? !['paused','ready'].includes(state) : !availableTimes.length)
    el.playLabel.textContent = state === 'running' ? 'กำลังจำลอง' : state === 'paused' ? 'จำลองต่อ' : 'เริ่มจำลอง'
    el.playButton.title = state === 'paused' ? 'ทำชุดที่พักไว้ต่อ' : 'เริ่มชุดทดลอง MATLAB'
    el.pauseButton.disabled = busy || state !== 'running'
    el.resetButton.disabled = busy || Boolean(otherOwner) || !['ready','paused','running','pausing'].includes(state)
  }
  function selectEnd() {
    const index = availableTimes.indexOf(el.startTime.value)
    if (index >= 0) el.endTime.value = availableTimes[Math.min(index + 2, availableTimes.length - 1)]
  }
  function setTimes() {
    const previous = el.endTime.value
    el.endTime.innerHTML = el.startTime.innerHTML
    if (previous >= el.startTime.value && availableTimes.includes(previous)) el.endTime.value = previous
    else selectEnd()
    if (batch) applySettings(batch)
    if (!availableTimes.length && !batchId) showMessage('ยังไม่มีข้อมูลโหลด กรุณาตรวจข้อมูลที่หน้านำเข้าข้อมูล')
    controls()
  }
  function applySettings(data) {
    const previousLimit = Number(el.limitPercent.value)
    for (const [id,value] of Object.entries({ transformerMva:data.config.transformer_mva, limitPercent:data.config.limit_percent,
      powerFactor:data.config.power_factor, duration:data.inputs.duration_s, referenceVoltage:data.inputs.reference_voltage_V,
      initialSoc:data.inputs.initial_soc * 100, startTime:data.rows[0].time, endTime:data.rows.at(-1).time })) {
      if (['startTime','endTime'].includes(id) && !Array.from(el[id].options).some(o => o.value === value)) el[id].add(new Option(value,value))
      el[id].value = value
    }
    if (previousLimit !== Number(el.limitPercent.value)) redrawLoadLimit()
  }
  function render(data) {
    batch = data
    if (!matlabMode) return
    el.batch.hidden = false
    applySettings(data)
    const row = data.rows[data.frame.index]
    const key = data.id + '/' + row.id
    if (key !== selectedFrame && data.status !== 'ready') {
      selectedFrame = key
      renderSimulationUpdate(data.frame)
    }
    el.playbackState.textContent = labels[data.status] || data.status
    el.playbackState.className = 'playback-state' + (data.status === 'running' ? ' playing' : '')
    const state = data.status === 'running' && !row.summary && row.active_units ? 'กำลังรอผล MATLAB' : labels[row.status]
    el.batchMessage.textContent = [row.time, state, row.active_units ? 'เป้า ' + number(row.target_power_kW) + ' kW' : 'ไม่มีรถชาร์จ',
      row.summary ? 'วัดได้ ' + number(row.summary.power_kW) + ' kW' : '', data.message].filter(Boolean).join(' · ')
    const latest = data.rows.findLast(entry => entry.summary)
    el.latestMeasurement.hidden = !latest
    if (latest) {
      const measured = latest.summary
      el.latestMeasurement.textContent = `ผลวัดล่าสุด ${latest.time} · เป้า ${number(latest.target_power_kW)} kW · วัดได้ ${number(measured.power_kW)} kW · คลาดเคลื่อน ${number(measured.error_percent)}% · ${number(measured.voltage_V)} V · ${number(measured.current_A)} A`
    }
    const complete = data.rows.filter(r => r.summary).length
    el.progressText.textContent = 'ได้ผลวัด ' + complete + ' จาก ' + data.rows.length + ' แถว'
    el.exportCsv.href = `/api/circuit/batches/${data.id}/export.csv`
    const newSignature = JSON.stringify(data.rows.map(r => [r.id,r.status,r.summary,r.message]))
    if (signature !== newSignature) {
      signature = newSignature; el.rows.replaceChildren()
      for (const row of data.rows) {
        const tr = document.createElement('tr'); tr.dataset.state = row.status
        const cell = text => { const td = document.createElement('td'); td.textContent = text; tr.append(td); return td }
        const timeButton = document.createElement('button')
        timeButton.textContent = row.time
        timeButton.addEventListener('click', () => { dayView.select(row.time); el.inspectTime.scrollIntoView({block:'center'}) })
        cell('').append(timeButton)
        cell(number(row.active_units)); cell(`${number(row.target_power_kW)} kW / ${number(row.target_current_A)} A`)
        const m = row.summary
        cell(m ? `${number(m.power_kW)} kW / ${number(m.voltage_V)} V / ${number(m.current_A)} A` : '—')
        cell(m ? `${m.error_percent >= 0 ? '+' : ''}${number(m.error_percent)}%` : '—')
        cell(m ? (m.stable_tail ? 'ผ่านเกณฑ์เบื้องต้น' : 'ยังแกว่ง') : '—').className = m && !m.stable_tail ? 'auto-warning' : ''
        const grid = cell(row.control_status === 'LIMITED' ? `ยังเกิน ${number(row.remaining_over_limit_kVA)} kVA` : 'อยู่ในขีดจำกัด')
        grid.className = row.control_status === 'LIMITED' ? 'auto-warning' : 'auto-good'
        const status = cell(labels[row.status] || row.status)
        if (row.message) { const note = document.createElement('small'); note.textContent = row.message; status.append(note) }
        if (row.status === 'complete') { const button = document.createElement('button'); button.textContent = 'ดูกราฟ'; button.setAttribute('aria-label',`ดูกราฟเวลา ${row.time}`); button.addEventListener('click',()=>showDetail(row.id)); status.append(' ',button) }
        el.rows.append(tr)
      }
      const visited = data.status === 'ready' ? [] : data.rows.slice(0, data.frame.index + 1)
      const chartData = {labels:visited.map(r=>r.time),datasets:[
        {label:'กำลังเป้าหมาย (kW)',data:visited.map(r=>r.target_power_kW),borderColor:'#dc8c34',borderDash:[6,4]},
        {label:'กำลังเฉลี่ยจาก MATLAB (kW)',data:visited.map(r=>r.summary?.power_kW ?? null),borderColor:'#157d73',backgroundColor:'#157d73',spanGaps:false},
      ]}
      if (comparison) { comparison.data = chartData; comparison.update() } else {
        comparison = chart(el.comparisonChart,chartData)
        comparison.options.onClick = (_event, points) => {
          const row = batch.rows[points[0]?.index]
          if (row) dayView.select(row.time)
            if (row?.summary) showDetail(row.id)
        }
      }
    }
    controls()
    dayView.load()
    dayView.display()
  }
  async function showDetail(rowId) {
    const request = ++detailRequest
    const selectedTime = batch?.rows.find(row => row.id === rowId)?.time
    dayView.select(selectedTime)
    try {
      const data = await api(`/batches/${batchId}/rows/${rowId}`)
      if (request !== detailRequest || !matlabMode || dayView.time !== selectedTime) return
      el.detail.hidden = false
      const r = data.result, m = r.summary
      el.detailTitle.textContent = `ผลวงจรเวลา ${data.snapshot.time} · เป้าหมาย ${number(r.target_kW)} kW`
      el.detailSummary.textContent = `เฉลี่ยช่วง ${number(m.window_start_s)}–${number(m.window_end_s)} s · กำลัง ${number(m.power_kW)} kW (ช่วงแกว่ง ${number(m.power_min_kW)}–${number(m.power_max_kW)} kW) · DC bus ${number(m.dc_bus_V)} V · ใช้เวลาคำนวณ ${number(r.wall_time_s)} s · ${m.stable_tail ? 'ผ่านเกณฑ์ความนิ่งเบื้องต้น' : 'ช่วงท้ายยังแกว่ง'} ไม่ใช่การรับรองวงจร`
      detailCharts.forEach(c=>c.destroy()); detailCharts=[]
      for (const [canvas,key,unit,target,color] of [[el.detailPower,'power_kW','kW',r.target_kW,'#157d73'],[el.detailCurrent,'current_A','A',r.target_current_A,'#795ab7'],[el.detailVoltage,'voltage_V','V',null,'#316fbb']]) {
        const points = r.series.time_s.map((x,i)=>({x,y:r.series[key][i]}))
        const datasets = [{label:`วัดจากวงจร (${unit})`,data:points,borderColor:color,pointRadius:0}]
        if (target !== null) datasets.push({label:`เป้าหมาย (${unit})`,data:[{x:0,y:target},{x:r.duration_s,y:target}],borderColor:'#dc8c34',borderDash:[6,4],pointRadius:0})
        const c = chart(canvas,{datasets},{type:'linear',title:{display:true,text:'เวลาภายในวงจร (s)'}})
        c.options.scales.y.title.text = unit; c.options.interaction.mode = 'nearest'; c.update(); detailCharts.push(c)
      }
      el.detail.scrollIntoView({behavior:reducedMotion ? 'instant' : 'smooth',block:'start'})
    } catch(e) { showMessage(e.message) }
  }
  async function loadHistory() {
    const list = await api('/batches'); el.history.replaceChildren(); el.history.className = 'auto-history-list'
    if (!list.length) { el.history.textContent = 'ยังไม่มีชุดทดลองที่บันทึกไว้'; return }
    for (const item of list) {
      const a = document.createElement('a'); a.href = `/dashboard?mode=matlab&batch=${item.id}`
      a.textContent = `${item.start_time}–${item.end_time} · ${new Date(item.created_at).toLocaleString('th-TH')} · ${labels[item.status] || item.status} · ${item.completed}/${item.count} ผล · ${item.id.slice(0,8)}`
      el.history.append(a)
    }
  }

  async function refresh() {
    if (!batchId) return
    if (loading) { reload = true; return }
    loading = true
    try {
      do {
        reload = false
        render(await api('/batches/' + encodeURIComponent(batchId) + '/dashboard'))
      } while (reload)
    } catch (error) { showMessage(error.message) }
    finally { loading = false; if (matlabMode) controls() }
  }
  async function action(command) {
    if (busy || !batchId) return
    busy = true; controls()
    try {
      await api('/batches/' + batchId + '/action',post({action:command}))
      el.dashboardMessage.hidden = true
      await refresh()
    } catch (error) { showMessage(error.message) }
    finally { busy = false; controls() }
  }
  async function start() {
    if (batchId) { dayView.setOverview(false); return action('start') }
    if (busy || !validateSettings() || !el.initialSoc.reportValidity() || !el.referenceVoltage.reportValidity()) return
    if (el.endTime.value < el.startTime.value) { showMessage('เลือกเวลาสิ้นสุดตั้งแต่เวลาเริ่มต้นขึ้นไป'); return }
    dayView.setOverview(false)
    busy = true; controls(); saveSettings()
    try {
      const created = await api('/batches',post({start_time:el.startTime.value,end_time:el.endTime.value,step_minutes:5,
        reference_voltage_V:Number(el.referenceVoltage.value),initial_soc:Number(el.initialSoc.value)/100,
        duration_s:Number(el.duration.value),config:simulationOptions()}))
      batchId = created.id
      window.history.replaceState(null,'','/dashboard?mode=matlab&batch=' + batchId)
      await api('/batches/' + batchId + '/action',post({action:'start'}))
      el.dashboardMessage.hidden = true
    } catch (error) { showMessage(error.message) }
    finally { busy = false; await refresh(); controls() }
  }
  let gridStart = '', matlabStart = ''
  function showMode() {
    el.newBatchButton.hidden = !matlabMode || !batchId
    document.body.dataset.mode = matlabMode ? 'matlab' : 'grid'
    el.batchContext.hidden = !matlabMode
    el.engineBar.hidden = !matlabMode
    el.circuitSettings.hidden = !matlabMode
    for (const id of ['speedField','seekButton','manualLaunch']) el[id].hidden = matlabMode
    for (const id of ['endField','matlabResults']) el[id].hidden = !matlabMode
    for (const [link, active] of [[el.gridModeLink,!matlabMode],[el.matlabModeLink,matlabMode]]) {
      if (active) link.setAttribute('aria-current','page')
      else link.removeAttribute('aria-current')
    }
    if (matlabMode) {
      el.timeLabel.textContent = 'เริ่มเวลา'
      el.timeHelp.textContent = 'แต่ละเวลาใช้ผลจัดสรรของตู้ 50 kW หนึ่งตู้ รอผลวงจรก่อนเดินไปเวลาถัดไป'
      el.pauseLabel.textContent = 'พัก'
      el.pauseButton.title = 'พักหลังเก็บผลแถวปัจจุบัน แล้วเล่นต่อได้'
      el.resetLabel.textContent = 'หยุด'
      el.resetButton.title = 'จบชุดนี้หลังเก็บผลแถวปัจจุบัน'
      refreshQueue()
      if (availableTimes.includes(matlabStart)) el.startTime.value = matlabStart
      if (availableTimes.length || batch) setTimes()
      else controls()
      if (batch) { selectedFrame = ''; render(batch) }
      refresh()
    } else {
      el.timeLabel.textContent = 'เริ่มที่เวลา'
      el.timeHelp.textContent = 'หนึ่งช่วงเวลาในตารางโหลดเท่ากับ 5 นาที'
      el.pauseLabel.textContent = 'พัก'
      el.pauseButton.title = 'หยุดที่แถวนี้ กดจำลองต่อจากแถวถัดไปได้'
      el.resetLabel.textContent = 'รีเซ็ต'
      el.resetButton.title = 'รีเซ็ตการเล่นและผลบนหน้าจอ'
      el.playButton.title = 'เริ่มหรือเล่นต่อ'
      for (const key of Object.keys(STORAGE_KEYS)) {
        el[key].disabled = false
        el[key].value = localStorage.getItem(STORAGE_KEYS[key]) || el[key].defaultValue
      }
      if (availableTimes.includes(gridStart)) el.startTime.value = gridStart
      setRunning(false)
    }
  }
  async function switchMode(nextMode, event) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (matlabMode === nextMode || busy || commandPending) return
    if (matlabMode) matlabStart = el.startTime.value
    else gridStart = el.startTime.value
    matlabMode = nextMode
    dayView.invalidate()
    resetDisplay()
    el.dashboardMessage.hidden = true
    el.playbackState.textContent = 'พร้อมเริ่ม'
    const url = matlabMode ? '/dashboard?mode=matlab' + (batchId ? '&batch=' + encodeURIComponent(batchId) : '') : '/dashboard'
    window.history.replaceState(null, '', url)
    showMode()
    dayView.load()
    await refreshState()
  }
  el.gridModeLink.addEventListener('click', event => switchMode(false, event))
  el.matlabModeLink.addEventListener('click', event => switchMode(true, event))
  el.startTime.addEventListener('change', () => { if (matlabMode) selectEnd() })
  el.newBatchButton.addEventListener('click', () => {
    window.location.assign('/dashboard?mode=matlab&new=1')
  })
  el.closeDetail.addEventListener('click',()=>{el.detail.hidden=true;detailRequest++})
  el.history.parentElement.addEventListener('toggle',event=>{
    if (event.target.open) loadHistory().catch(error=>showMessage(error.message))
  })
  el.latestGraph.addEventListener('click', () => {
    const latest = batch?.rows.findLast(row => row.summary)
    if (latest) showDetail(latest.id)
  })
  socket.on('circuit:updated', id => {
    if (!matlabMode) return
    refreshQueue()
    if (id === batchId) refresh()
  })
  socket.on('connect', () => { if (matlabMode) { refreshQueue(); refresh() } })
  socket.on('disconnect', () => {
    queueVersion++
    queueKnown = false
    if (matlabMode) controls()
  })
  function rowAt(time) { return batch?.rows.find(row => row.time === time) }
  return { start, action, controls, setTimes, selectEnd, showMode, rowAt, get id() { return batchId },
    openDetail(time) { const row = rowAt(time); if (row?.summary) showDetail(row.id) } }
}
