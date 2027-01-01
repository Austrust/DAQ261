// The token never leaves the page except in same-origin request headers.
// A new session cannot inherit an in-flight response, even across a reconnect.
let current = null,
  boot = '',
  pending = null,
  locked = false,
  status = null,
  historyRows = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function guard(session) {
  DAQ.check(session && session === current, tr('Disconnected.', '已断开。'));
}
function release() {
  const previous = current;
  current = null;
  if (previous) {
    previous.token = '';
    for (const request of previous.requests) request.abort();
  }
  boot = '';
  status = pending = null;
  locked = false;
  historyRows = [];
  $('token').value = '';
  $('history').replaceChildren();
  $('session').hidden = true;
  $('login').hidden = false;
  $('stop').disabled = $('progress').hidden = true;
  clearView();
  refreshLabels();
  controls();
}
$('disconnect').onclick = () => {
  release();
  note(
    tr(
      'Disconnected. A capture already on the board can continue.',
      '已清除令牌并断开连接。板上已开始的采集仍可继续。',
    ),
  );
};
window.addEventListener('pagehide', () => {
  release();
  note('');
});

// A state-changing request is sent once. On timeout, look up the run via Refresh.
async function request(session, path, body, raw = false) {
  guard(session);
  const controller = new AbortController();
  session.requests.add(controller);
  const timer = setTimeout(() => controller.abort(), raw ? 15000 : 8000);
  try {
    const options = {
      mode: 'same-origin',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Token': session.token },
      signal: controller.signal,
    };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch('/api/' + path, options);
    guard(session);
    if (response.status === 401 || response.status === 403) {
      release();
      note(tr('Access denied. Check the acquisition token.', '连接被拒绝，请核对采集令牌。'), true);
      throw Error('unauthorized');
    }
    if (raw && response.ok) {
      const data = new Uint8Array(await response.arrayBuffer());
      guard(session);
      return { data, headers: response.headers };
    }
    const r = await response.json();
    guard(session);
    const mismatch =
      r.error === 'wrong_boot' || r.error === 'wrong_run' || (r.ok && boot && r.boot !== boot);
    DAQ.check(
      !mismatch,
      tr('Boot or run changed. Refresh to check the board.', '设备重启或记录已改变，请刷新。'),
    );
    DAQ.check(response.ok && r.ok && !raw, r.msg || r.error || `HTTP ${response.status}`);
    DAQ.check(
      r.device === 'daq261' && r.schema === 3 && r.protocol === 2 && /^[a-f0-9]{16}$/.test(r.boot),
      tr('Unexpected device or data format.', '设备或数据格式不符。'),
    );
    return r;
  } finally {
    clearTimeout(timer);
    session.requests.delete(controller);
  }
}
async function action(fn) {
  if (locked || !current) return;
  const session = current;
  locked = true;
  controls();
  try {
    await fn(session);
  } catch (error) {
    if (session === current) {
      clearView();
      boot = '';
      status = null;
      historyRows = [];
      renderStatus();
      note(
        `${error.message} ` +
          tr(
            'Use Refresh to look up the run before retrying.',
            '重试前请先用「刷新」查看记录，避免重复提交。',
          ),
        true,
      );
    }
  } finally {
    if (session === current) {
      pending = null;
      locked = false;
      $('stop').disabled = true;
      $('progress').hidden = true;
      controls();
    }
  }
}
function plan() {
  const channels = [$('p0').value, $('p1').value].join(',').split(',').filter(Boolean);
  return { channels, sps: +$('sps').value };
}
function controls() {
  for (const key of ['name', 'amount', 'unit', 'p0', 'p1', 'sps']) $(key).disabled = locked;
  $('sync').disabled = !current || locked;
  $('history').disabled = $('load').disabled = locked || !boot || !$('history').value;
  const { channels, sps } = plan(),
    width = channels.length,
    n = +$('amount').value;
  const seconds = $('unit').value === 'seconds';
  const reserve = seconds ? Math.floor((n * sps * 105) / 100) + 2 * width : n * width;
  const limit = seconds ? 3600 : Math.floor(Math.min(600000, sps * 2000) / Math.max(1, width));
  const tooLong = !Number.isInteger(n) || n < 1 || n > limit;
  const full = !!status && (status.runs >= 192 || reserve > status.free_points);
  $('amount').max = limit;
  $('once').disabled = locked || !boot || !width;
  $('start').disabled = $('once').disabled || tooLong || full;
  $('selection').className = !width || tooLong || full ? 'bad' : '';
  text(
    'selection',
    !width
      ? tr('Choose an input.', '至少选择一路。')
      : tooLong
        ? tr(`Use a whole number from 1 to ${limit}.`, `请输入 1 到 ${limit} 的整数。`)
        : full
          ? tr(
              'Insufficient buffer. Shorten the run or export before reboot.',
              '缓存不足。缩短采集或先导出再重启。',
            )
          : (width === 1
              ? tr('Continuous', '单路连续')
              : tr(`${width} inputs scanned`, `${width} 路轮询`)) +
            (sps === 20
              ? tr(' · 50/60 Hz rejection', ' · 50/60 Hz 抑制')
              : sps === 2000
                ? ' · Turbo'
                : '') +
            tr(
              ` · reserves ${reserve.toLocaleString()} points`,
              ` · 预留 ${reserve.toLocaleString()} 点`,
            ),
  );
}
for (const id of ['p0', 'p1', 'sps']) $(id).onchange = controls;
$('amount').oninput = controls;
$('unit').onchange = () => {
  $('amount').value = $('unit').value === 'seconds' ? '5' : '1024';
  controls();
};
function renderStatus(prefer) {
  text(
    'network',
    status
      ? `${status.fw} · ${status.wifi.ip} · ${pending ? 'SAMPLING' : status.state}`
      : current
        ? tr('Refresh required', '请刷新')
        : tr('Disconnected', '未连接'),
  );
  text(
    'space',
    status
      ? tr(
          `${status.runs} runs · ${status.free_points.toLocaleString()} free points`,
          `${status.runs} 段 · 可用 ${status.free_points.toLocaleString()} 点`,
        )
      : '',
  );
  $('history').replaceChildren();
  for (const row of historyRows) {
    const flag = row.active
      ? tr(' · sampling', ' · 采集中')
      : row.error
        ? tr(' · incomplete', ' · 未完成')
        : '';
    $('history').add(
      new Option(`#${row.id}  ${row.run_id} · ${row.n} ${tr('frames', '帧')}${flag}`, row.id),
    );
  }
  if (prefer) $('history').value = String(prefer);
}
function refreshLabels() {
  renderStatus($('history').value);
  controls();
}
async function catalog(session, prefer) {
  const s = await request(session, 'status');
  guard(session);
  DAQ.check(
    Number.isInteger(s.runs) && s.runs >= 0 && s.runs <= 192 && Number.isInteger(s.free_points) && s.wifi,
    tr('Invalid device status.', '设备状态异常。'),
  );
  boot = s.boot;
  const rows = [];
  let before = s.runs + 1,
    active = 0;
  while (before > 1) {
    const { entries } = await request(session, `catalog?boot=${boot}&before=${before}`);
    guard(session);
    DAQ.check(entries?.length && entries.length <= 20, tr('Invalid catalog.', '记录目录异常。'));
    for (const row of entries) {
      DAQ.check(row.id === before - 1, tr('Invalid run order.', '记录顺序异常。'));
      if (row.active) active = row.id;
      rows.push(row);
      before = row.id;
    }
  }
  status = s;
  historyRows = rows;
  renderStatus(prefer);
  return active;
}
async function getData(session, r) {
  if (!r.n) {
    clearView();
    note(tr('No complete frames. ', '没有完整帧。') + (r.error || ''), true);
    return;
  }
  DAQ.validate(r);
  const bytes = new Uint8Array(r.frame_bytes * r.n);
  for (let offset = 0; offset < r.n; offset += 4096) {
    const count = Math.min(4096, r.n - offset);
    note(`${tr('Reading', '正在读取')} ${offset + count} / ${r.n} ${tr('frames', '帧')}`);
    const path = `raw?id=${r.id}&boot=${r.boot}&offset=${offset}&count=${count}`;
    const { data, headers } = await request(session, path, undefined, true);
    guard(session);
    DAQ.check(
      headers.get('X-Frame-Offset') === String(offset) &&
        headers.get('X-Frame-Count') === String(count) &&
        data.length === count * r.frame_bytes,
      tr('Unexpected block range or length.', '原码分块范围或长度异常。'),
    );
    bytes.set(data, offset * r.frame_bytes);
  }
  show(DAQ.decode(r, bytes));
}
function points(list) {
  $('readout').hidden = false;
  $('cards').replaceChildren();
  for (const [i, p] of list.entries())
    card(
      i,
      p.channel,
      fmt(p.V, 8) + ' V',
      `+${p.t_us} µs`,
      `${tr('Code', '原码')} ${p.code}`,
      p.near_rail ? tr('Near rail', '接近满量程') : '',
      false,
    );
}
async function run(session, id, name) {
  const r = await request(session, `run?id=${id}&boot=${boot}`);
  DAQ.check(
    r.type === 'run' && r.id === id && r.meta.run_id === name,
    tr('Run ID mismatch.', '记录标识不符。'),
  );
  return r;
}
async function follow(session, r) {
  guard(session);
  const id = r.id,
    name = r.meta.run_id;
  clearView();
  while (r.active) {
    pending = r;
    $('stop').disabled = false;
    $('progress').hidden = false;
    text('network', `${r.fw} · SAMPLING`);
    $('progress').value = Math.min(
      1,
      r.meta.frames ? r.n / r.meta.frames : (r.duration_us || 0) / (1e6 * r.meta.seconds),
    );
    text('caption', name + tr(' · latest frame', ' · 最新一帧'));
    if (r.latest) points(r.latest);
    note(
      tr(`${r.n} frames stored. Reconnect before reboot.`, `已存 ${r.n} 帧，断线后请在重启前重新连接。`),
    );
    await wait(500);
    guard(session);
    r = await run(session, id, name);
    guard(session);
  }
  pending = null;
  $('stop').disabled = true;
  await catalog(session, id);
  guard(session);
  await getData(session, r);
}
async function sync(session) {
  clearView();
  boot = '';
  note(tr('Checking the board…', '正在核对设备…'));
  const active = await catalog(session);
  guard(session);
  if (active)
    await follow(
      session,
      await run(session, active, historyRows.find((row) => row.id === active).run_id),
    );
  else
    note(tr('Ready. Start a capture or load an existing run.', '已连接。开始采集或选择历史记录回放。'));
}
$('login').onsubmit = (event) => {
  event.preventDefault();
  if (locked || current) return;
  const token = $('token').value;
  $('token').value = '';
  if (!/^[A-Za-z0-9._-]{16,63}$/.test(token))
    return note(tr('Check token format.', '请核对令牌格式。'), true);
  current = { token, requests: new Set() };
  $('login').hidden = true;
  $('session').hidden = false;
  return action(sync);
};
$('sync').onclick = () => action(sync);
$('load').onclick = () =>
  action(async (session) => {
    const id = +$('history').value,
      name = historyRows.find((row) => row.id === id).run_id;
    await follow(session, await run(session, id, name));
  });
$('stop').onclick = async () => {
  if (!pending || $('stop').disabled) return;
  const session = current,
    id = pending.id;
  $('stop').disabled = true;
  try {
    await request(session, `run/stop?boot=${boot}&id=${id}`, {});
  } catch (error) {
    if (session === current && pending?.id === id) note(error.message, true);
  }
};
$('once').onclick = () =>
  action(async (session) => {
    if (!boot) return;
    clearView();
    note(tr('Reading one frame…', '正在读取一帧…'));
    const r = await request(session, 'sample?boot=' + boot, plan()),
      s = r.sample;
    guard(session);
    text('caption', tr('Frame #', '单帧 #') + s.seq);
    points(s.values);
    text('stamp', `${s.sps} SPS · ${s.start_us} µs`);
    $('snapshot').disabled = false;
    $('snapshot').onclick = () =>
      download(`${r.boot}-sample-${s.seq}.csv`, [
        'boot,seq,start_us,channel,gain,t_us,code,V,near_rail\r\n',
        ...s.values.map(
          (p, i) =>
            [
              r.boot,
              s.seq,
              s.start_us,
              p.channel,
              s.gains[i],
              p.t_us,
              p.code,
              p.code / (4096000 * s.gains[i]),
              +p.near_rail,
            ].join(',') + '\r\n',
        ),
      ]);
    note(tr('Save this frame before the next operation.', '单帧仅读取一次，请在下一次操作前保存。'));
  });
$('form').onsubmit = (e) => {
  e.preventDefault();
  controls();
  if ($('start').disabled) return;
  return action(async (session) => {
    const body = {
      ...plan(),
      [$('unit').value]: +$('amount').value,
      utc: new Date().toISOString().replaceAll(':', ''),
    };
    if ($('name').value.trim()) body.run_id = $('name').value.trim();
    clearView();
    note(tr('Submitting…', '正在提交…'));
    const r = await request(session, 'run?boot=' + boot, body);
    guard(session);
    DAQ.check(
      r.type === 'run' &&
        Number.isInteger(r.id) &&
        r.id > 0 &&
        r.id <= 192 &&
        (!body.run_id || r.meta.run_id === body.run_id),
      tr('Unexpected run response.', '受理记录不符。'),
    );
    $('name').value = '';
    await follow(session, r);
  });
};
release();
