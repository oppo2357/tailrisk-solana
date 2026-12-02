// TailRisk Solana Quant Workstation — Frontend Controller
// Zero frameworks required; high-DPI custom Canvas charts + live CoinGecko & Solana RPC APIs

const state = {
  activeTab: 'lp',
  activePoolAddress: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
  activePoolName: 'SOL / USDC (Orca)',
  cgApiKey: '',
  cgTier: 'public',
  lastLpResult: null,
  lastBacktestResult: null,
  lastAuditResult: null,
  rwaLoaded: false,
};

const $ = (id) => document.getElementById(id);

function fmtUsd(n, decimals = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  return `${sign}$${abs.toFixed(decimals)}`;
}

function fmtPrice(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toExponential(3)}`;
}

function fmtPct(n, signed = true) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const sign = signed && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

function fmtBps(n, signed = false) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const sign = signed && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(1)} bps`;
}

function fmtTs(unixSec) {
  if (!unixSec) return '—';
  const d = new Date(unixSec * 1000);
  return d.toISOString().replace('T', ' ').slice(5, 16);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.cgApiKey) {
    headers['x-coingecko-key'] = state.cgApiKey;
    headers['x-coingecko-tier'] = state.cgTier;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function renderAnomalyTags(anomalies) {
  if (!anomalies || anomalies.length === 0) {
    return '<span class="tag tag-ok">CLEAN</span>';
  }
  return anomalies
    .map((a) => {
      const cls = a.severity === 'critical' ? 'tag-crit' : a.severity === 'warn' ? 'tag-warn' : 'tag-info';
      const short = a.code
        .replace('INFLATED_RESERVE_SUSPECT', 'RESERVE SUSPECT')
        .replace('EXTREME_TURNOVER_WASH_RISK', 'WASH RISK')
        .replace('DEAD_OR_COLLAPSED_POOL', 'COLLAPSED')
        .replace('THIN_LIQUIDITY', 'THIN TVL')
        .replace('MISSING_FEE_METADATA', 'DEF FEE');
      return `<span class="tag ${cls}" title="${escapeHtml(a.message)}">${short}</span>`;
    })
    .join(' ');
}

function setActivePool(address, label) {
  state.activePoolAddress = address;
  state.activePoolName = label || address.slice(0, 12);
  $('active-pool-name').textContent = state.activePoolName;
  $('active-pool-address').textContent = state.activePoolAddress;
  document.querySelectorAll('.preset-btn').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.pool === address);
  });
}

// ============================================================
// HIGH-DPI CANVAS CHART RENDERERS
// ============================================================
function setupHiDpiCanvas(canvas, cssHeight) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(480, Math.round(rect.width || 880));
  const height = cssHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function drawLpChart(result) {
  const canvas = $('lp-chart-canvas');
  const { ctx, width, height } = setupHiDpiCanvas(canvas, 350);
  const tl = result.timeline;
  if (!tl || tl.length < 2) return;

  const padL = 68;
  const padR = 18;
  const padTop = 18;
  const splitY = 212;
  const bottomTop = 236;
  const padBot = 28;
  const plotW = width - padL - padR;
  const topH = splitY - padTop;
  const botH = height - bottomTop - padBot;

  const xOf = (i) => padL + (i / (tl.length - 1)) * plotW;

  // TOP PANE: Equity comparison (LP Total vs HODL vs LP Excl Fees)
  const eqVals = tl.flatMap((p) => [p.lpTotalValueUsd, p.hodlValueUsd, p.lpValueExclFeesUsd]);
  let minEq = Math.min(...eqVals);
  let maxEq = Math.max(...eqVals);
  const eqPad = Math.max((maxEq - minEq) * 0.12, 10);
  minEq -= eqPad;
  maxEq += eqPad;
  const yEq = (v) => padTop + (1 - (v - minEq) / (maxEq - minEq)) * topH;

  // Subtle horizontal grid
  ctx.strokeStyle = '#eceae3';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#767e90';
  ctx.font = '11px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  for (let g = 0; g <= 4; g++) {
    const val = minEq + ((maxEq - minEq) * g) / 4;
    const y = yEq(val);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(width - padR, y);
    ctx.stroke();
    ctx.fillText(fmtUsd(val, 0), padL - 8, y + 4);
  }

  // Fill between LP Total and LP Excl Fees (Fee buffer visualization)
  ctx.beginPath();
  tl.forEach((p, i) => {
    const x = xOf(i);
    const y = yEq(p.lpTotalValueUsd);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  for (let i = tl.length - 1; i >= 0; i--) {
    ctx.lineTo(xOf(i), yEq(tl[i].lpValueExclFeesUsd));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(15, 109, 99, 0.11)';
  ctx.fill();

  const drawSeries = (getter, color, lineW, dash = []) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.setLineDash(dash);
    ctx.beginPath();
    tl.forEach((p, i) => {
      const x = xOf(i);
      const y = yEq(getter(p));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  };

  drawSeries((p) => p.hodlValueUsd, '#64748b', 1.6, [5, 4]);
  drawSeries((p) => p.lpValueExclFeesUsd, '#d97706', 1.5);
  drawSeries((p) => p.lpTotalValueUsd, '#0f6d63', 2.3);

  // BOTTOM PANE: Price vs [lowerPrice, upperPrice] CLMM Active Corridor
  const { lowerPrice, upperPrice } = result.assumptions;
  const pxVals = [...tl.map((p) => p.price), lowerPrice, upperPrice];
  let minPx = Math.min(...pxVals);
  let maxPx = Math.max(...pxVals);
  const pxPad = Math.max((maxPx - minPx) * 0.14, minPx * 0.01);
  minPx -= pxPad;
  maxPx += pxPad;
  const yPx = (v) => bottomTop + (1 - (v - minPx) / (maxPx - minPx)) * botH;

  // Active corridor shading
  const yUpper = yPx(upperPrice);
  const yLower = yPx(lowerPrice);
  ctx.fillStyle = 'rgba(4, 120, 87, 0.09)';
  ctx.fillRect(padL, yUpper, plotW, yLower - yUpper);

  ctx.save();
  ctx.strokeStyle = 'rgba(4, 120, 87, 0.55)';
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, yUpper);
  ctx.lineTo(width - padR, yUpper);
  ctx.moveTo(padL, yLower);
  ctx.lineTo(width - padR, yLower);
  ctx.stroke();
  ctx.restore();

  // Price line
  ctx.strokeStyle = '#14171f';
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  tl.forEach((p, i) => {
    const x = xOf(i);
    const y = yPx(p.price);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Bottom labels
  ctx.fillStyle = '#767e90';
  ctx.font = '10.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(fmtPrice(upperPrice), padL - 8, yUpper + 3);
  ctx.fillText(fmtPrice(lowerPrice), padL - 8, yLower + 3);

  ctx.textAlign = 'left';
  ctx.fillText('PRICE vs. ACTIVE CLMM RANGE', padL + 4, bottomTop - 6);

  const tickCount = 5;
  for (let t = 0; t < tickCount; t++) {
    const idx = Math.round((t / (tickCount - 1)) * (tl.length - 1));
    ctx.textAlign = t === 0 ? 'left' : t === tickCount - 1 ? 'right' : 'center';
    ctx.fillText(fmtTs(tl[idx].timestamp), xOf(idx), height - 8);
  }
}

function drawBacktestChart(result) {
  const canvas = $('bt-chart-canvas');
  const { ctx, width, height } = setupHiDpiCanvas(canvas, 350);
  const eq = result.equityCurve;
  if (!eq || eq.length < 2) return;

  const padL = 68;
  const padR = 18;
  const padTop = 18;
  const splitY = 225;
  const ddTop = 248;
  const padBot = 28;
  const plotW = width - padL - padR;
  const topH = splitY - padTop;
  const ddH = height - ddTop - padBot;

  const xOf = (i) => padL + (i / (eq.length - 1)) * plotW;

  const allVals = eq.flatMap((p) => [p.netEquityUsd, p.grossEquityUsd, p.buyHoldEquityUsd]);
  let minV = Math.min(...allVals);
  let maxV = Math.max(...allVals);
  const pad = Math.max((maxV - minV) * 0.12, 20);
  minV -= pad;
  maxV += pad;
  const yVal = (v) => padTop + (1 - (v - minV) / (maxV - minV)) * topH;

  ctx.strokeStyle = '#eceae3';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#767e90';
  ctx.font = '11px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  for (let g = 0; g <= 4; g++) {
    const val = minV + ((maxV - minV) * g) / 4;
    const y = yVal(val);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(width - padR, y);
    ctx.stroke();
    ctx.fillText(fmtUsd(val, 0), padL - 8, y + 4);
  }

  // Shade friction drag gap between Gross and Net
  ctx.beginPath();
  eq.forEach((p, i) => {
    if (i === 0) ctx.moveTo(xOf(i), yVal(p.grossEquityUsd));
    else ctx.lineTo(xOf(i), yVal(p.grossEquityUsd));
  });
  for (let i = eq.length - 1; i >= 0; i--) {
    ctx.lineTo(xOf(i), yVal(eq[i].netEquityUsd));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(190, 18, 60, 0.10)';
  ctx.fill();

  const drawLine = (getter, color, lw, dash = []) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.setLineDash(dash);
    ctx.beginPath();
    eq.forEach((p, i) => {
      const x = xOf(i);
      const y = yVal(getter(p));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  };

  drawLine((p) => p.buyHoldEquityUsd, '#64748b', 1.5, [5, 4]);
  drawLine((p) => p.grossEquityUsd, '#d97706', 1.6);
  drawLine((p) => p.netEquityUsd, '#0f6d63', 2.3);

  // Underwater Drawdown Pane
  const maxDd = Math.max(2, ...eq.map((p) => p.drawdownPct));
  const yDd = (d) => ddTop + (d / maxDd) * ddH;

  ctx.beginPath();
  ctx.moveTo(padL, ddTop);
  eq.forEach((p, i) => ctx.lineTo(xOf(i), yDd(p.drawdownPct)));
  ctx.lineTo(xOf(eq.length - 1), ddTop);
  ctx.closePath();
  ctx.fillStyle = 'rgba(190, 18, 60, 0.18)';
  ctx.fill();

  ctx.strokeStyle = '#be123c';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  eq.forEach((p, i) => {
    const x = xOf(i);
    const y = yDd(p.drawdownPct);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#767e90';
  ctx.font = '10.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText('0%', padL - 8, ddTop + 4);
  ctx.fillText(`-${maxDd.toFixed(1)}%`, padL - 8, height - padBot);

  ctx.textAlign = 'left';
  ctx.fillText('NET UNDERWATER DRAWDOWN', padL + 4, ddTop - 6);

  for (let t = 0; t < 5; t++) {
    const idx = Math.round((t / 4) * (eq.length - 1));
    ctx.textAlign = t === 0 ? 'left' : t === 4 ? 'right' : 'center';
    ctx.fillText(fmtTs(eq[idx].timestamp), xOf(idx), height - 8);
  }
}

function drawAuditChart(swaps) {
  const canvas = $('audit-chart-canvas');
  const { ctx, width, height } = setupHiDpiCanvas(canvas, 240);
  if (!swaps || swaps.length === 0) {
    ctx.fillStyle = '#767e90';
    ctx.font = '12px "IBM Plex Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No audited swaps to plot yet.', width / 2, height / 2);
    return;
  }

  const padL = 56;
  const padR = 16;
  const padTop = 18;
  const padBot = 32;
  const plotW = width - padL - padR;
  const plotH = height - padTop - padBot;

  const vals = swaps.map((s) => s.slippageBps);
  const maxAbs = Math.max(25, ...vals.map((v) => Math.abs(v))) * 1.15;
  const zeroY = padTop + plotH / 2;
  const yOf = (bps) => zeroY - (bps / maxAbs) * (plotH / 2);

  // Axis & zero line
  ctx.strokeStyle = '#c8c5ba';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, zeroY);
  ctx.lineTo(width - padR, zeroY);
  ctx.stroke();

  ctx.fillStyle = '#767e90';
  ctx.font = '10.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`+${maxAbs.toFixed(0)}`, padL - 6, padTop + 8);
  ctx.fillText('0 bps', padL - 6, zeroY + 4);
  ctx.fillText(`-${maxAbs.toFixed(0)}`, padL - 6, height - padBot);

  const barGap = 6;
  const barW = Math.max(8, Math.min(36, (plotW - barGap * swaps.length) / swaps.length));
  const step = plotW / swaps.length;

  swaps.forEach((s, i) => {
    const cx = padL + i * step + step / 2;
    const x = cx - barW / 2;
    const y = yOf(s.slippageBps);
    const h = Math.abs(y - zeroY);
    ctx.fillStyle = s.slippageBps > 0 ? '#be123c' : '#047857';
    ctx.fillRect(x, Math.min(y, zeroY), barW, Math.max(2, h));

    ctx.fillStyle = '#4b5262';
    ctx.textAlign = 'center';
    ctx.fillText(s.pairLabel.split('/')[0].trim().slice(0, 5), cx, height - 10);
  });
}

// ============================================================
// WORKSPACE CONTROLLERS
// ============================================================
async function loadHealth() {
  try {
    const h = await apiFetch('/api/health');
    $('hdr-slot').textContent = h.solanaMainnetSlot ? h.solanaMainnetSlot.toLocaleString('en-US') : 'offline';
    $('hdr-sol').textContent = h.solPriceUsd ? fmtPrice(h.solPriceUsd) : '—';
    $('hdr-tier').textContent = h.coingeckoTier || 'public';
  } catch {
    $('hdr-slot').textContent = 'err';
  }
}

function renderPoolSearchResults(pools, title) {
  $('pool-results-title').textContent = `${title} (${pools.length} Solana pools)`;
  const tbody = $('pool-results-body');
  if (!pools.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No matching Solana pools found.</td></tr>';
  } else {
    tbody.innerHTML = pools
      .slice(0, 15)
      .map(
        (p) => `
      <tr>
        <td><strong>${escapeHtml(p.name)}</strong><br/><span class="mono helper-text">${escapeHtml(p.address.slice(0, 12))}...</span></td>
        <td class="mono">${escapeHtml(p.dexId)}</td>
        <td class="num">${fmtPrice(p.basePriceUsd)}</td>
        <td class="num">${fmtUsd(p.reserveUsd, 0)}</td>
        <td class="num">${fmtUsd(p.volume24hUsd, 0)}</td>
        <td class="num">${p.turnoverRatio24h.toFixed(2)}x</td>
        <td>${renderAnomalyTags(p.anomalies)}</td>
        <td><button class="btn btn-primary btn-xs select-pool-btn" data-addr="${escapeHtml(p.address)}" data-name="${escapeHtml(p.name)} (${escapeHtml(p.dexId)})">Select</button></td>
      </tr>`
      )
      .join('');
    tbody.querySelectorAll('.select-pool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActivePool(btn.dataset.addr, btn.dataset.name);
        $('pool-results-drawer').classList.add('is-hidden');
        if (state.activeTab === 'lp') runLpSimulation();
        else if (state.activeTab === 'backtest') runBacktest();
      });
    });
  }
  $('pool-results-drawer').classList.remove('is-hidden');
}

async function runLpSimulation() {
  const btn = $('btn-run-lp');
  btn.disabled = true;
  btn.textContent = 'Simulating CLMM...';
  try {
    const tfVal = $('lp-timeframe').value;
    const timeframe = tfVal === 'minute' ? 'minute' : tfVal === 'day' ? 'day' : 'hour';
    const aggregate = tfVal === 'minute' ? 15 : 1;
    const feeOverride = Number($('lp-fee-override').value);

    const data = await apiFetch('/api/lp/simulate', {
      method: 'POST',
      body: JSON.stringify({
        poolAddress: state.activePoolAddress,
        capitalUsd: Number($('lp-capital').value) || 10000,
        rangeLowerPct: Number($('lp-lower').value) || -12,
        rangeUpperPct: Number($('lp-upper').value) || 12,
        timeframe,
        aggregate,
        limit: Number($('lp-limit').value) || 168,
        feeRateBps: feeOverride > 0 ? feeOverride : undefined,
        activeLiquidityShareAssumption: (Number($('lp-active-share').value) || 35) / 100,
      }),
    });

    state.lastLpResult = data;
    setActivePool(data.pool.address, `${data.pool.name} (${data.pool.dexId})`);

    const m = data.metrics;
    const a = data.assumptions;

    // Anomalies
    $('lp-anomaly-banner').innerHTML = (data.pool.anomalies || [])
      .filter((x) => x.severity !== 'info')
      .map(
        (x) =>
          `<div class="alert-row alert-${x.severity}"><strong>${escapeHtml(x.code)}:</strong> <span>${escapeHtml(x.message)}</span></div>`
      )
      .join('');

    // KPIs
    $('lp-k-total').textContent = fmtUsd(m.lpTotalFinalUsd);
    $('lp-k-netpnl').textContent = `${fmtUsd(m.netPnlUsd)} (${fmtPct(m.netPnlPct)})`;
    $('lp-k-netpnl').className = `kpi-sub mono ${m.netPnlUsd >= 0 ? 'txt-pos' : 'txt-neg'}`;

    $('lp-k-fees').textContent = fmtUsd(m.cumulativeFeesUsd);
    $('lp-k-fees').className = 'kpi-val mono txt-pos';
    $('lp-k-feeapr').textContent = `${m.annualizedFeeAprPct.toFixed(1)}% Est. Fee APR`;

    $('lp-k-il').textContent = fmtUsd(m.impermanentLossUsd);
    $('lp-k-il').className = `kpi-val mono ${m.impermanentLossUsd < -0.01 ? 'txt-neg' : ''}`;
    $('lp-k-ilpct').textContent = `${fmtPct(m.impermanentLossPct)} vs HODL`;

    $('lp-k-vshodl').textContent = fmtUsd(m.netVsHodlUsd);
    $('lp-k-vshodl').className = `kpi-val mono ${m.netVsHodlUsd >= 0 ? 'txt-pos' : 'txt-neg'}`;
    $('lp-k-tir').textContent = `Time in Range: ${m.timeInRangePct.toFixed(1)}%`;

    $('lp-k-dd').textContent = `-${m.maxDrawdownPct.toFixed(2)}%`;
    $('lp-k-breakeven').textContent =
      m.breakEvenDaysAtAvgFeeRate !== null
        ? `IL Breakeven: ${m.breakEvenDaysAtAvgFeeRate.toFixed(1)}d`
        : 'IL Breakeven: N/A';

    // On-chain verification
    const oc = data.onChainVerification;
    $('lp-onchain-kv').innerHTML = oc
      ? `
      <div class="kv-row"><span>Mainnet Account</span><strong class="mono ${oc.verifiedOnChain ? 'txt-pos' : 'txt-neg'}">${oc.verifiedOnChain ? 'VERIFIED' : 'UNVERIFIED'}</strong></div>
      <div class="kv-row"><span>Protocol Owner</span><strong class="mono">${escapeHtml(oc.protocolLabel)}</strong></div>
      <div class="kv-row"><span>Solana Slot</span><strong class="mono">${oc.slot ? oc.slot.toLocaleString('en-US') : '—'}</strong></div>
      <div class="kv-row"><span>Account Space</span><strong class="mono">${oc.dataLength ? `${oc.dataLength} bytes` : '—'}</strong></div>`
      : '<div class="kv-row"><span>Status</span><strong>Unavailable</strong></div>';

    // Disclosed Assumptions
    $('lp-assumptions-kv').innerHTML = `
      <div class="kv-row"><span>Entry → Final Px</span><strong class="mono">${fmtPrice(a.entryPrice)} → ${fmtPrice(m.finalPrice)}</strong></div>
      <div class="kv-row"><span>Price Corridor</span><strong class="mono">${fmtPrice(a.lowerPrice)} – ${fmtPrice(a.upperPrice)}</strong></div>
      <div class="kv-row"><span>Fee Rate</span><strong class="mono">${a.feeRateBps} bps (${a.feeRateSource})</strong></div>
      <div class="kv-row"><span>Capital Efficiency</span><strong class="mono">${a.capitalEfficiencyMultiplier.toFixed(2)}x vs v2</strong></div>
      <div class="kv-row"><span>Est. Active Share</span><strong class="mono">${(a.userShareOfActiveLiquidity * 100).toFixed(4)}%</strong></div>
      <div class="kv-row"><span>Window</span><strong class="mono">${a.candleCount} bars (${a.periodDays.toFixed(1)}d)</strong></div>`;

    $('lp-chart-subtitle').textContent = `${data.pool.name} (${data.pool.dexId}) · ${a.periodDays.toFixed(1)}d CoinGecko OHLCV · Corridor ${fmtPrice(a.lowerPrice)}–${fmtPrice(a.upperPrice)} · Ended: ${m.endedSide.replaceAll('_', ' ')}`;

    drawLpChart(data);

    // Sibling pools table
    const sibs = data.siblingPools || [];
    const sibBody = $('lp-siblings-body');
    if (!sibs.length) {
      sibBody.innerHTML = '<tr><td colspan="8" class="empty-cell">No additional liquid Solana pools found for this base token.</td></tr>';
    } else {
      sibBody.innerHTML = sibs
        .map(
          (p) => `
        <tr>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td class="mono">${escapeHtml(p.dexId)}</td>
          <td class="num">${(p.inferredFeeRate * 10000).toFixed(1)} bps</td>
          <td class="num">${fmtUsd(p.reserveUsd, 0)}</td>
          <td class="num">${fmtUsd(p.volume24hUsd, 0)}</td>
          <td class="num">${p.turnoverRatio24h.toFixed(2)}x</td>
          <td>${renderAnomalyTags(p.anomalies)}</td>
          <td><button class="btn btn-subtle btn-xs compare-pool-btn" data-addr="${escapeHtml(p.address)}" data-name="${escapeHtml(p.name)} (${escapeHtml(p.dexId)})">Simulate</button></td>
        </tr>`
        )
        .join('');
      sibBody.querySelectorAll('.compare-pool-btn').forEach((b) => {
        b.addEventListener('click', () => {
          setActivePool(b.dataset.addr, b.dataset.name);
          runLpSimulation();
        });
      });
    }
  } catch (err) {
    $('lp-anomaly-banner').innerHTML = `<div class="alert-row alert-critical"><strong>Simulation Error:</strong> <span>${escapeHtml(err.message)}</span></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run CLMM Simulation';
  }
}

async function runBacktest() {
  const btn = $('btn-run-bt');
  btn.disabled = true;
  btn.textContent = 'Running Backtest...';
  try {
    const feeVal = $('bt-fee-bps').value.trim();
    const data = await apiFetch('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify({
        poolAddress: state.activePoolAddress,
        strategy: $('bt-strategy').value,
        capitalUsd: Number($('bt-capital').value) || 10000,
        positionSizeFraction: (Number($('bt-size').value) || 50) / 100,
        timeframe: $('bt-timeframe').value,
        limit: Number($('bt-limit').value) || 240,
        dexFeeBps: feeVal !== '' ? Number(feeVal) : undefined,
        priorityFeeSol: Number($('bt-priority-sol').value) || 0,
        effectiveDepthFraction: (Number($('bt-depth-frac').value) || 50) / 100,
      }),
    });

    state.lastBacktestResult = data;
    setActivePool(data.pool.address, `${data.pool.name} (${data.pool.dexId})`);

    const m = data.metrics;
    const a = data.assumptions;
    const sd = data.survivorshipDiagnostics;

    // Warnings
    const alerts = [];
    if (sd.liquidityCollapseDetected) {
      alerts.push({
        sev: 'critical',
        title: 'SURVIVORSHIP / COLLAPSE ALERT',
        msg: `Peak-to-trough collapse ${sd.peakToTroughPriceCollapsePct.toFixed(1)}% · Max single-trade impact ${sd.maxSingleTradeImpactBps.toFixed(0)} bps.`,
      });
    }
    for (const w of sd.warnings) {
      alerts.push({ sev: 'warn', title: 'LIQUIDITY DIAGNOSTIC', msg: w });
    }
    $('bt-warning-banner').innerHTML = alerts
      .map((x) => `<div class="alert-row alert-${x.sev}"><strong>${x.title}:</strong> <span>${escapeHtml(x.msg)}</span></div>`)
      .join('');

    $('bt-k-net').textContent = fmtUsd(m.netFinalEquityUsd);
    $('bt-k-netret').textContent = fmtPct(m.netReturnPct);
    $('bt-k-netret').className = `kpi-sub mono ${m.netReturnPct >= 0 ? 'txt-pos' : 'txt-neg'}`;

    $('bt-k-gross').textContent = fmtUsd(m.grossFinalEquityUsd);
    $('bt-k-grossret').textContent = `${fmtPct(m.grossReturnPct)} (before slippage/fees)`;

    $('bt-k-friction').textContent = `-${fmtUsd(m.totalFrictionUsd)}`;
    $('bt-k-friction').className = 'kpi-val mono txt-neg';
    $('bt-k-dragpct').textContent = `-${m.frictionDragPct.toFixed(2)}% of capital`;

    $('bt-k-bh').textContent = fmtUsd(m.buyHoldFinalEquityUsd);
    $('bt-k-excess').textContent = `Excess vs B&H: ${fmtPct(m.excessReturnVsBuyHoldPct)}`;
    $('bt-k-excess').className = `kpi-sub mono ${m.excessReturnVsBuyHoldPct >= 0 ? 'txt-pos' : 'txt-neg'}`;

    $('bt-k-sharpe').textContent = `${m.annualizedSharpe.toFixed(2)} / -${m.maxDrawdownPct.toFixed(1)}%`;
    $('bt-k-winrate').textContent = `Win ${m.winRatePct.toFixed(0)}% (${m.roundTrips} round-trips)`;

    $('bt-assumptions-kv').innerHTML = `
      <div class="kv-row"><span>Execution Model</span><strong>t-1 close → t open</strong></div>
      <div class="kv-row"><span>DEX Swap Fee</span><strong class="mono">${a.dexFeeBps} bps</strong></div>
      <div class="kv-row"><span>Effective Depth</span><strong class="mono">${fmtUsd(a.effectiveReserveUsd, 0)}</strong></div>
      <div class="kv-row"><span>Priority Gas / Tx</span><strong class="mono">${a.priorityFeeSol} SOL (${fmtUsd(a.priorityFeeUsdPerSwap, 3)})</strong></div>
      <div class="kv-row"><span>Max Trade Impact</span><strong class="mono">${sd.maxSingleTradeImpactBps.toFixed(1)} bps</strong></div>
      <div class="kv-row"><span>Zero-Vol Bars</span><strong class="mono">${sd.zeroVolumeCandles} / ${a.candleCount}</strong></div>`;

    // Friction breakdown bar
    const totF = Math.max(0.0001, m.totalFrictionUsd);
    const pFee = (m.totalDexFeesUsd / totF) * 100;
    const pSlip = (m.totalSlippageUsd / totF) * 100;
    const pGas = (m.totalPriorityFeesUsd / totF) * 100;
    $('bt-friction-breakdown').innerHTML = `
      <div class="kv-row">
        <span><strong>On-Chain Friction Breakdown</strong> (${m.tradeCount} fills)</span>
        <span class="mono">DEX Fees: ${fmtUsd(m.totalDexFeesUsd)} (${pFee.toFixed(0)}%) · AMM Slippage: ${fmtUsd(m.totalSlippageUsd)} (${pSlip.toFixed(0)}%) · Priority Gas: ${fmtUsd(m.totalPriorityFeesUsd)} (${pGas.toFixed(0)}%)</span>
      </div>
      <div class="friction-track">
        <div class="f-seg-fee" style="width:${pFee}%"></div>
        <div class="f-seg-slip" style="width:${pSlip}%"></div>
        <div class="f-seg-gas" style="width:${pGas}%"></div>
      </div>`;

    $('bt-chart-subtitle').textContent = `${data.pool.name} (${data.pool.dexId}) · ${a.strategy.replaceAll('_', ' ')} · ${a.periodDays.toFixed(1)}d · Peak-to-trough asset move: -${sd.peakToTroughPriceCollapsePct.toFixed(1)}%`;
    drawBacktestChart(data);

    $('bt-trade-count-label').textContent = `${m.tradeCount} fills (${m.roundTrips} closed round-trips)`;
    const tbody = $('bt-trades-body');
    if (!data.trades.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">Strategy generated 0 signals on this window. Try a longer lookback or another strategy.</td></tr>';
    } else {
      tbody.innerHTML = data.trades
        .map(
          (t) => `
        <tr>
          <td class="mono">${t.id}</td>
          <td class="mono">${fmtTs(t.timestamp)}</td>
          <td><span class="tag ${t.side === 'buy' ? 'tag-ok' : 'tag-warn'}">${t.side.toUpperCase()}</span></td>
          <td class="num">${fmtPrice(t.signalPrice)}</td>
          <td class="num">${fmtPrice(t.executedPrice)}</td>
          <td class="num">${fmtUsd(t.notionalUsd)}</td>
          <td class="num ${t.slippageBps > 150 ? 'txt-neg' : ''}">${fmtBps(t.slippageBps)}</td>
          <td class="num txt-neg">-${fmtUsd(t.totalFrictionUsd)}</td>
          <td class="num ${t.pnlNetUsd === null ? '' : t.pnlNetUsd >= 0 ? 'txt-pos' : 'txt-neg'}">${t.pnlNetUsd === null ? '—' : fmtUsd(t.pnlNetUsd)}</td>
          <td>${escapeHtml(t.reason)}${t.liquidityWarning ? `<br/><span class="txt-neg">${escapeHtml(t.liquidityWarning)}</span>` : ''}</td>
        </tr>`
        )
        .join('');
    }
  } catch (err) {
    $('bt-warning-banner').innerHTML = `<div class="alert-row alert-critical"><strong>Backtest Error:</strong> <span>${escapeHtml(err.message)}</span></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Friction-Aware Backtest';
  }
}

async function discoverRecentTraders() {
  const btn = $('btn-discover-traders');
  btn.disabled = true;
  btn.textContent = 'Fetching live swappers...';
  try {
    const data = await apiFetch(`/api/pools/recent-traders?pool=${encodeURIComponent(state.activePoolAddress)}`);
    const strip = $('recent-traders-strip');
    const list = $('recent-traders-list');
    strip.classList.remove('is-hidden');
    if (!data.traders || !data.traders.length) {
      list.innerHTML = '<span class="helper-text">No recent swappers returned for this pool.</span>';
      return;
    }
    list.innerHTML = data.traders
      .map(
        (t) =>
          `<button class="preset-btn pick-trader-btn" data-wallet="${escapeHtml(t.walletAddress)}">${escapeHtml(t.walletAddress.slice(0, 6))}…${escapeHtml(t.walletAddress.slice(-4))} (${t.lastTradeKind} ${fmtUsd(t.lastTradeUsd, 0)})</button>`
      )
      .join('');
    list.querySelectorAll('.pick-trader-btn').forEach((b) => {
      b.addEventListener('click', () => {
        $('audit-wallet-input').value = b.dataset.wallet;
        runWalletAudit();
      });
    });
  } catch (err) {
    $('audit-notes-banner').innerHTML = `<div class="alert-row alert-critical"><strong>Discovery Error:</strong> <span>${escapeHtml(err.message)}</span></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Discover Live Active Mainnet Swappers';
  }
}

async function runWalletAudit() {
  const walletAddress = $('audit-wallet-input').value.trim();
  if (!walletAddress) {
    $('audit-notes-banner').innerHTML = '<div class="alert-row alert-warn"><strong>Input Required:</strong> <span>Paste a Solana wallet address, connect Phantom/Solflare, or click "Discover Live Active Mainnet Swappers".</span></div>';
    return;
  }

  const btn = $('btn-run-audit');
  btn.disabled = true;
  btn.textContent = 'Scanning Solana RPC...';
  $('audit-notes-banner').innerHTML = '';

  try {
    const data = await apiFetch('/api/audit/wallet', {
      method: 'POST',
      body: JSON.stringify({
        walletAddress,
        limit: Number($('audit-limit').value) || 12,
      }),
    });
    state.lastAuditResult = data;
    const s = data.summary;

    $('au-k-vol').textContent = fmtUsd(s.totalNotionalUsd);
    $('au-k-count').textContent = `${data.auditedSwaps} audited / ${data.decodedSwaps} swaps (${data.scannedSignatures} txs)`;

    $('au-k-slip').textContent = fmtUsd(s.totalHiddenSlippageUsd);
    $('au-k-slip').className = `kpi-val mono ${s.totalHiddenSlippageUsd > 0 ? 'txt-neg' : 'txt-pos'}`;
    $('au-k-avgbps').textContent = `VWAP Slippage: ${fmtBps(s.volumeWeightedAvgSlippageBps, true)}`;

    $('au-k-gas').textContent = fmtUsd(s.totalNetworkFeesUsd, 4);
    $('au-k-drag').textContent = `Total Drag: ${fmtUsd(s.totalExecutionDragUsd)}`;

    $('au-k-med').textContent = fmtBps(s.medianSlippageBps, true);
    $('au-k-range').textContent =
      s.worstFillSlippageBps !== null
        ? `Best ${fmtBps(s.bestFillSlippageBps, true)} / Worst ${fmtBps(s.worstFillSlippageBps, true)}`
        : 'No priced swaps';

    if (data.notes && data.notes.length) {
      $('audit-notes-banner').innerHTML = `<div class="alert-row alert-info"><strong>Audit Notes:</strong> <span>${escapeHtml(data.notes.slice(0, 3).join(' | '))}</span></div>`;
    }

    drawAuditChart(data.swaps);

    const dexBody = $('audit-dex-body');
    if (!data.byDex.length) {
      dexBody.innerHTML = '<tr><td colspan="5" class="empty-cell">No benchmarkable DEX swaps found in the scanned window.</td></tr>';
    } else {
      dexBody.innerHTML = data.byDex
        .map(
          (d) => `
        <tr>
          <td><strong>${escapeHtml(d.dexLabel)}</strong></td>
          <td class="num">${d.swapCount}</td>
          <td class="num">${fmtUsd(d.notionalUsd)}</td>
          <td class="num ${d.avgSlippageBps > 0 ? 'txt-neg' : 'txt-pos'}">${fmtBps(d.avgSlippageBps, true)}</td>
          <td class="num ${d.totalHiddenCostUsd > 0 ? 'txt-neg' : 'txt-pos'}">${fmtUsd(d.totalHiddenCostUsd)}</td>
        </tr>`
        )
        .join('');
    }

    const swapsBody = $('audit-swaps-body');
    if (!data.swaps.length) {
      swapsBody.innerHTML = '<tr><td colspan="10" class="empty-cell">No swaps with USD pricing matched in these transactions. Try another active trader or increase tx limit.</td></tr>';
    } else {
      swapsBody.innerHTML = data.swaps
        .map(
          (sw) => `
        <tr>
          <td class="mono">${fmtTs(sw.blockTime)}</td>
          <td>${escapeHtml(sw.dexLabel)}</td>
          <td class="mono"><strong>${escapeHtml(sw.pairLabel)}</strong></td>
          <td><span class="tag ${sw.side === 'buy' ? 'tag-ok' : 'tag-warn'}">${sw.side.toUpperCase()}</span></td>
          <td class="num">${fmtUsd(sw.notionalUsd)}</td>
          <td class="num">${fmtPrice(sw.realizedPriceUsd)}</td>
          <td class="num">${fmtPrice(sw.marketRefPriceUsd)}<br/><span class="helper-text">${escapeHtml(sw.marketRefSource.replace('coingecko_', 'CG '))}</span></td>
          <td class="num ${sw.slippageBps > 0 ? 'txt-neg' : 'txt-pos'}">${fmtBps(sw.slippageBps, true)}</td>
          <td class="num ${sw.hiddenCostUsd > 0 ? 'txt-neg' : 'txt-pos'}">${fmtUsd(sw.hiddenCostUsd)}</td>
          <td class="mono"><a href="https://solscan.io/tx/${encodeURIComponent(sw.signature)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sw.signature.slice(0, 8))}↗</a></td>
        </tr>`
        )
        .join('');
    }
  } catch (err) {
    $('audit-notes-banner').innerHTML = `<div class="alert-row alert-critical"><strong>Audit Error:</strong> <span>${escapeHtml(err.message)}</span></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Audit Real Swaps';
  }
}

async function loadRwaMonitor() {
  const btn = $('btn-refresh-rwa');
  btn.disabled = true;
  btn.textContent = 'Scanning Solana...';
  try {
    const syms = $('rwa-symbols-input').value.trim();
    const qs = syms ? `?symbols=${encodeURIComponent(syms)}` : '';
    const data = await apiFetch(`/api/rwa/monitor${qs}`);
    state.rwaLoaded = true;

    $('rwa-k-count').textContent = String(data.assetCount);
    $('rwa-k-tvl').textContent = fmtUsd(data.totalTrackedTvlUsd, 0);
    $('rwa-k-vol').textContent = fmtUsd(data.totalTrackedVolume24hUsd, 0);

    const widest = data.assets.reduce(
      (best, row) => (row.venueSpreadBps > best.venueSpreadBps ? row : best),
      { symbol: '—', venueSpreadBps: 0 }
    );
    $('rwa-k-spread').textContent = fmtBps(widest.venueSpreadBps);
    $('rwa-k-spread-sym').textContent = widest.symbol !== '—' ? `Widest on ${widest.symbol}` : 'Single venue';

    const tbody = $('rwa-table-body');
    if (!data.assets.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No liquid Solana tokenized equity pools returned.</td></tr>';
      return;
    }

    tbody.innerHTML = data.assets
      .map((row) => {
        const bestV = row.venues[0];
        return `
        <tr>
          <td><strong>${escapeHtml(row.symbol)}</strong><br/><span class="helper-text">${row.venues.length} Solana venue(s)</span></td>
          <td class="num">${fmtPrice(row.medianPriceUsd)}</td>
          <td class="num ${row.venueSpreadBps > 50 ? 'txt-warn' : ''}">${fmtBps(row.venueSpreadBps)}</td>
          <td class="num">${fmtUsd(row.totalReserveUsd, 0)}</td>
          <td class="num">${fmtUsd(row.totalVolume24hUsd, 0)}</td>
          <td class="mono">${escapeHtml(row.bestVenueFor10k)}</td>
          <td class="num">${fmtBps(bestV.impact1kBps)}</td>
          <td class="num ${bestV.impact10kBps > 100 ? 'txt-neg' : ''}">${fmtBps(bestV.impact10kBps)}</td>
          <td class="num ${bestV.impact50kBps > 300 ? 'txt-neg' : ''}">${fmtBps(bestV.impact50kBps)}</td>
          <td>
            <button class="btn btn-subtle btn-xs rwa-jump-lp" data-addr="${escapeHtml(bestV.poolAddress)}" data-name="${escapeHtml(bestV.poolName)} (${escapeHtml(bestV.dexId)})">LP</button>
            <button class="btn btn-subtle btn-xs rwa-jump-bt" data-addr="${escapeHtml(bestV.poolAddress)}" data-name="${escapeHtml(bestV.poolName)} (${escapeHtml(bestV.dexId)})">Backtest</button>
          </td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.rwa-jump-lp').forEach((b) => {
      b.addEventListener('click', () => {
        setActivePool(b.dataset.addr, b.dataset.name);
        switchTab('lp');
        runLpSimulation();
      });
    });
    tbody.querySelectorAll('.rwa-jump-bt').forEach((b) => {
      b.addEventListener('click', () => {
        setActivePool(b.dataset.addr, b.dataset.name);
        switchTab('backtest');
        runBacktest();
      });
    });
  } catch (err) {
    $('rwa-table-body').innerHTML = `<tr><td colspan="10" class="empty-cell txt-neg">${escapeHtml(err.message)}</td></tr>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Scan Live Venues';
  }
}

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('is-active', p.id === `panel-${tabId}`));
  $('shared-pool-bar').classList.toggle('is-hidden', tabId === 'audit' || tabId === 'rwa');

  if (tabId === 'backtest' && !state.lastBacktestResult) {
    runBacktest();
  }
  if (tabId === 'rwa' && !state.rwaLoaded) {
    loadRwaMonitor();
  }
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ============================================================
// EVENT WIRING & INITIAL BOOT
// ============================================================
document.querySelectorAll('.nav-tab').forEach((b) => {
  b.addEventListener('click', () => switchTab(b.dataset.tab));
});

document.querySelectorAll('.preset-btn[data-pool]').forEach((b) => {
  b.addEventListener('click', () => {
    setActivePool(b.dataset.pool, b.dataset.label);
    if (state.activeTab === 'lp') runLpSimulation();
    else if (state.activeTab === 'backtest') runBacktest();
  });
});

$('btn-load-trending').addEventListener('click', async () => {
  try {
    const data = await apiFetch('/api/pools/trending');
    renderPoolSearchResults(data.pools || [], 'Trending Solana Pools');
  } catch (err) {
    alert(err.message);
  }
});

$('btn-pool-search').addEventListener('click', async () => {
  const q = $('pool-search-input').value.trim();
  if (!q) return;
  // Direct Solana pool address shortcut
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) {
    setActivePool(q, `Pool ${q.slice(0, 8)}...`);
    if (state.activeTab === 'lp') runLpSimulation();
    else runBacktest();
    return;
  }
  try {
    const data = await apiFetch(`/api/pools/search?q=${encodeURIComponent(q)}`);
    renderPoolSearchResults(data.pools || [], `Search: "${q}"`);
  } catch (err) {
    alert(err.message);
  }
});

$('pool-search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('btn-pool-search').click();
});

$('btn-close-drawer').addEventListener('click', () => $('pool-results-drawer').classList.add('is-hidden'));

$('lp-active-share').addEventListener('input', (e) => {
  $('lp-active-share-val').textContent = `${e.target.value}%`;
});
$('bt-depth-frac').addEventListener('input', (e) => {
  $('bt-depth-val').textContent = `${e.target.value}%`;
});

$('btn-run-lp').addEventListener('click', runLpSimulation);
$('btn-run-bt').addEventListener('click', runBacktest);
$('btn-run-audit').addEventListener('click', runWalletAudit);
$('btn-discover-traders').addEventListener('click', discoverRecentTraders);
$('btn-refresh-rwa').addEventListener('click', loadRwaMonitor);

$('btn-connect-wallet').addEventListener('click', async () => {
  const provider = window.solana || window.phantom?.solana || window.solflare;
  if (!provider || typeof provider.connect !== 'function') {
    $('audit-notes-banner').innerHTML =
      '<div class="alert-row alert-info"><strong>No Browser Wallet Detected:</strong> <span>Install Phantom or Solflare to connect directly, or paste any Solana mainnet address / click "Discover Live Active Mainnet Swappers".</span></div>';
    return;
  }
  try {
    const resp = await provider.connect();
    const pubkey = resp?.publicKey?.toString?.() || provider.publicKey?.toString?.();
    if (pubkey) {
      $('audit-wallet-input').value = pubkey;
      runWalletAudit();
    }
  } catch (err) {
    $('audit-notes-banner').innerHTML = `<div class="alert-row alert-warn"><strong>Wallet Connect Cancelled:</strong> <span>${escapeHtml(err.message)}</span></div>`;
  }
});

$('btn-export-lp').addEventListener('click', () => {
  if (!state.lastLpResult) return;
  downloadFile(
    `tailrisk-lp-${state.lastLpResult.pool.baseSymbol}-${Date.now()}.json`,
    JSON.stringify(state.lastLpResult, null, 2),
    'application/json'
  );
});

$('btn-export-bt-csv').addEventListener('click', () => {
  if (!state.lastBacktestResult) return;
  const header = 'id,timestamp_utc,side,signal_price,executed_price,notional_usd,dex_fee_usd,slippage_bps,slippage_usd,priority_fee_usd,total_friction_usd,net_pnl_usd,reason\n';
  const rows = state.lastBacktestResult.trades
    .map((t) =>
      [
        t.id,
        new Date(t.timestamp * 1000).toISOString(),
        t.side,
        t.signalPrice,
        t.executedPrice,
        t.notionalUsd.toFixed(2),
        t.dexFeeUsd.toFixed(4),
        t.slippageBps.toFixed(2),
        t.slippageUsd.toFixed(4),
        t.priorityFeeUsd.toFixed(4),
        t.totalFrictionUsd.toFixed(4),
        t.pnlNetUsd === null ? '' : t.pnlNetUsd.toFixed(2),
        `"${String(t.reason).replaceAll('"', '""')}"`,
      ].join(',')
    )
    .join('\n');
  downloadFile(
    `tailrisk-backtest-${state.lastBacktestResult.pool.baseSymbol}-${Date.now()}.csv`,
    header + rows + `\n# Data by CoinGecko API (https://www.coingecko.com/en/api)\n`,
    'text/csv'
  );
});

// Session API key modal
$('btn-open-key-modal').addEventListener('click', () => $('key-modal').classList.remove('is-hidden'));
$('btn-close-key-modal').addEventListener('click', () => $('key-modal').classList.add('is-hidden'));
$('btn-save-key').addEventListener('click', () => {
  state.cgTier = $('cg-key-tier').value;
  state.cgApiKey = $('cg-key-input').value.trim();
  $('key-modal').classList.add('is-hidden');
  loadHealth();
});
$('btn-clear-key').addEventListener('click', () => {
  state.cgApiKey = '';
  state.cgTier = 'public';
  $('cg-key-input').value = '';
  $('cg-key-tier').value = 'public';
  $('key-modal').classList.add('is-hidden');
  loadHealth();
});

window.addEventListener('resize', () => {
  if (state.activeTab === 'lp' && state.lastLpResult) drawLpChart(state.lastLpResult);
  if (state.activeTab === 'backtest' && state.lastBacktestResult) drawBacktestChart(state.lastBacktestResult);
  if (state.activeTab === 'audit' && state.lastAuditResult) drawAuditChart(state.lastAuditResult.swaps);
});

// Boot
loadHealth();
runLpSimulation();
