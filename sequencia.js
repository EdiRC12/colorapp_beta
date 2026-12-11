// ============================================================================
// SEQUÊNCIA DE CORES
// Substitui: Inspecionar CMYK / Resultados CMYK / Cadastro CMYK
// Tabelas: sequencia_produto, sequencia_cores, apontamento_sequencia
// Lê (somente leitura) as tabelas antigas process_standards e inspecoes_processo
// para pré-carregar cadastros e manter o histórico nos resultados e no laudo.
// Depende de index.js: sb, productsdb, productDescriptions, coloristasDb,
// lookupColorista, saveOpState, showRequiredJustificationModal, checkLastInspectionStatus.
// ============================================================================

const SEQ_PROCESSO = [
  { name: 'CYAN', color: '#00AEEF' },
  { name: 'MAGENTA', color: '#EC008C' },
  { name: 'AMARELO', color: '#FFF200' },
  { name: 'PRETO', color: '#231F20' },
];
const SEQ_LEGADO_MAP = { Cyan: 'CYAN', Magenta: 'MAGENTA', Yellow: 'AMARELO', Black: 'PRETO' };
const SEQ_TOL_PADRAO = { dens: 0.10, tva: 5 };
const SEQ_MAX_ESTACOES = 8;
// Estação vazia: não é gravada no banco. Fica só o "buraco" no número da estação (ex.: 1,2,3,5).
const seqVazia = seq => ({ tipo: 'vazia', cor: 'VAZIA', seq, product_color_id: null, dens_target: null, tva_target: null, anilox: '', anilox_num: '', dupla_face: '' });
function seqComVazias(rows) {
  const porEstacao = new Map((rows || []).map(r => [Number(r.seq), r]));
  const ultima = Math.max(0, ...porEstacao.keys());
  const out = [];
  for (let e = 1; e <= ultima; e++) out.push(porEstacao.get(e) || seqVazia(e));
  return out;
}

let scState = null;     // cadastro em edição
let scDragIdx = null;
let scLista = [];       // [{ product_code, cab, cores: [...] }]
let saState = null;     // apontamento carregado
let srDados = [];       // resultados exibidos

// ---------------------------------------------------------------- utilitários
const seqNum = v => {
  if (v === '' || v === null || v === undefined) return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return isNaN(n) ? null : n;
};
const seqEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seqF = (v, d) => (v === null || v === undefined || v === '' || isNaN(v)) ? '—' : Number(v).toFixed(d);
const seqIn = (v, lo, hi) => (lo == null || v >= lo - 1e-9) && (hi == null || v <= hi + 1e-9);
const SEQ_DASH = '<span class="seq-muted">—</span>';

function seqMsg(id, html, color) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!html) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.innerHTML = html; el.style.color = color || 'var(--text-dark)'; el.style.display = 'block';
}
function seqData(ts) {
  if (!ts) return '-';
  let s = String(ts);
  if (!s.includes('Z') && !s.includes('+')) s = s.replace(' ', 'T') + 'Z';
  return new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}
function seqLab(item, especiais) {
  return (especiais || []).find(e => (item.product_color_id && e.id === item.product_color_id) || e.name === item.cor) || null;
}
function seqSwatch(item, especiais) {
  if (item.tipo === 'processo') return (SEQ_PROCESSO.find(p => p.name === item.cor) || {}).color || '#adb5bd';
  if (item.tipo === 'branco') return '#ffffff';
  const e = seqLab(item, especiais);
  return e ? `lab(${e.l}% ${e.a} ${e.b})` : '#adb5bd';
}
function seqSwatchById(item, code) {     // para listas: usa o cache global productsdb
  if (item.tipo !== 'especial') return seqSwatch(item, []);
  const db = typeof productsdb !== 'undefined' ? productsdb : [];
  const p = db.find(x => item.product_color_id && x.id === item.product_color_id)
    || (code ? db.find(x => x.name && x.name.toUpperCase() === `${code}-${item.cor}`) : null);
  return p ? `lab(${p.l}% ${p.a} ${p.b})` : '#adb5bd';
}

// ---------------------------------------------------------------- leitura
async function seqCoresDoProduto(code) {
  const prefix = code + '-';
  let rows = (typeof productsdb !== 'undefined' ? productsdb : []).filter(p => p.name && p.name.startsWith(prefix));
  if (!rows.length) {
    const { data, error } = await sb.from('products').select('id,name,l,a,b').ilike('name', `${code}-%`).order('name');
    if (error) throw error;
    rows = data || [];
  }
  return rows
    .map(p => ({ id: p.id, name: p.name.slice(prefix.length).trim().toUpperCase(), l: +p.l, a: +p.a, b: +p.b }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function seqLerSequencia(code) {
  const [cab, cores] = await Promise.all([
    sb.from('sequencia_produto').select('*').eq('product_code', code).limit(1),
    sb.from('sequencia_cores').select('*').eq('product_code', code).order('seq'),
  ]);
  if (cab.error) throw cab.error;
  if (cores.error) throw cores.error;
  if (!cab.data || !cab.data.length) return null;
  return { cab: cab.data[0], seq: cores.data || [] };
}

// Cadastro CMYK antigo -> formato novo (ordem desconhecida: Cyan, Magenta, Yellow, Black, especiais, Branco)
async function seqLerLegado(code) {
  const { data, error } = await sb.from('process_standards').select('*').eq('product_code', code).order('id');
  if (error) throw error;
  if (!data || !data.length) return null;
  const f = data[0];
  const seq = data.map(r => {
    const proc = SEQ_LEGADO_MAP[r.color_name];
    return {
      tipo: proc ? 'processo' : 'especial',
      cor: proc || String(r.color_name || '').trim().toUpperCase(),
      dens_target: r.dens_target,
      tva_target: proc ? r.tva_target : null,
      anilox: r.anilox_num || '',      // antigo "Nº Linhas / BCM"  -> Anilox (BCM)
      anilox_num: r.anilox || '',      // antigo "Número do anilox" -> Nº
      dupla_face: r.dupla_face || '',
    };
  });
  if (f.opac_target != null || f.opac_min != null || f.opac_max != null) {
    seq.push({ tipo: 'branco', cor: 'BRANCO', anilox: '', anilox_num: '', dupla_face: '' });
  }
  return { opac: { obj: f.opac_target, min: f.opac_min, max: f.opac_max }, seq };
}

async function seqBuscarPaginado(montarQuery) {
  let all = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await montarQuery().range(off, off + 999);
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < 1000) break;
  }
  return all;
}

// ============================================================================
// CADASTRO SEQUÊNCIA DE CORES
// ============================================================================
async function scCarregar(code) {
  const input = document.getElementById('sc_code');
  code = String(code ?? input.value).trim();
  input.value = code;
  seqMsg('sc_msg', '');
  seqMsg('sc_save_msg', '');
  if (!code) { seqMsg('sc_msg', 'Digite o código do produto.', 'var(--danger)'); return; }

  const descEl = document.getElementById('sc_desc');
  descEl.textContent = 'Buscando...';
  try {
    const especiais = await seqCoresDoProduto(code);
    const salvo = await seqLerSequencia(code);
    let origem = 'novo', opac = { obj: null, min: null, max: null }, tol = { ...SEQ_TOL_PADRAO }, seq = [];

    if (salvo) {
      origem = 'banco';
      opac = { obj: salvo.cab.opac_obj, min: salvo.cab.opac_min, max: salvo.cab.opac_max };
      tol = { dens: salvo.cab.dens_tol ?? SEQ_TOL_PADRAO.dens, tva: salvo.cab.tva_tol ?? SEQ_TOL_PADRAO.tva };
      seq = seqComVazias(salvo.seq).map(r => ({
        tipo: r.tipo, cor: r.cor, product_color_id: r.product_color_id,
        dens_target: r.dens_target, tva_target: r.tva_target,
        anilox: r.anilox || '', anilox_num: r.anilox_num || '', dupla_face: r.dupla_face || '',
      }));
    } else {
      const leg = await seqLerLegado(code);
      if (leg) { origem = 'legado'; opac = leg.opac; seq = leg.seq; }
    }
    seq.forEach(s => {
      if (s.tipo === 'especial' && !s.product_color_id) {
        const e = especiais.find(x => x.name === s.cor);
        if (e) s.product_color_id = e.id;
      }
    });

    scState = { code, especiais, opac, tol, seq, origem };
    descEl.textContent = productDescriptions[code] || 'Produto sem descrição cadastrada';
    document.getElementById('sc_opac_obj').value = opac.obj ?? '';
    document.getElementById('sc_opac_min').value = opac.min ?? '';
    document.getElementById('sc_opac_max').value = opac.max ?? '';
    document.getElementById('sc_editor').style.display = 'block';
    scRender();

    if (origem === 'legado') {
      seqMsg('sc_msg', '<i class="fas fa-info-circle"></i> Sequência pré-carregada do Cadastro CMYK antigo. Confira a ordem da máquina, complete os dados e salve.', 'var(--secondary)');
    } else if (origem === 'novo') {
      seqMsg('sc_msg', 'Produto sem sequência cadastrada. Clique nas cores na ordem em que vão na máquina.', 'var(--text-light)');
    }
  } catch (e) {
    console.error('Erro ao carregar sequência:', e);
    descEl.textContent = '';
    seqMsg('sc_msg', 'Erro ao buscar dados: ' + seqEsc(e.message), 'var(--danger)');
  }
}

function scAdd(tipo, cor, colorId) {
  if (!scState) return;
  if (tipo !== 'vazia' && scState.seq.some(s => s.cor === cor)) return;
  if (scState.seq.length >= SEQ_MAX_ESTACOES) {
    seqMsg('sc_save_msg', `A máquina tem ${SEQ_MAX_ESTACOES} estações. Remova uma linha antes de adicionar outra.`, 'var(--danger)');
    return;
  }
  seqMsg('sc_save_msg', '');
  const item = tipo === 'vazia' ? seqVazia(null)
    : { tipo, cor, product_color_id: colorId || null, dens_target: null, tva_target: null, anilox: '', anilox_num: '', dupla_face: '' };
  const iB = scState.seq.findIndex(s => s.tipo === 'branco');   // branco fica por último
  if (tipo !== 'branco' && iB >= 0) scState.seq.splice(iB, 0, item); else scState.seq.push(item);
  scRender();
}
function scAddOutra() {
  const el = document.getElementById('sc_custom');
  const nome = el.value.trim().toUpperCase();
  if (!nome) return;
  if (scState.seq.some(s => s.cor === nome)) { el.select(); return; }
  el.value = '';
  scAdd('especial', nome, null);
}
function scMover(i, d) {
  const j = i + d, s = scState.seq;
  if (j < 0 || j >= s.length) return;
  [s[i], s[j]] = [s[j], s[i]];
  scRender();
}
function scRemover(i) { scState.seq.splice(i, 1); scRender(); }
function scSet(i, k, v) { scState.seq[i][k] = v; }

function scRender() {
  const st = scState;
  const usadas = new Set(st.seq.filter(s => s.tipo !== 'vazia').map(s => s.cor));
  const btn = (tipo, nome, cor, id, title) => `<button type="button" class="seq-add-btn" ${usadas.has(nome) ? 'disabled' : ''} title="${seqEsc(title || '')}"
      onclick="scAdd('${tipo}', ${seqEsc(JSON.stringify(nome))}, ${id || 'null'})"><span class="color-sample" style="background:${cor}"></span>${seqEsc(nome)}</button>`;

  document.getElementById('sc_add_especiais').innerHTML = st.especiais.length
    ? st.especiais.map(e => btn('especial', e.name, `lab(${e.l}% ${e.a} ${e.b})`, e.id, `L ${e.l} a ${e.a} b ${e.b}`)).join('')
    : '<span class="seq-desc" style="margin:0">Nenhuma cor cadastrada com este código em "Cadastrar Produto".</span>';
  document.getElementById('sc_add_processo').innerHTML =
    SEQ_PROCESSO.map(p => btn('processo', p.name, p.color, null)).join('') + btn('branco', 'BRANCO', '#ffffff', null)
    + `<button type="button" class="seq-add-btn seq-add-vazia" onclick="scAdd('vazia', 'VAZIA', null)" title="Deixa uma estação da máquina sem cor">
        <span class="color-sample seq-sw-vazia"></span>ESTAÇÃO VAZIA</button>`;
  const cheias = st.seq.length >= SEQ_MAX_ESTACOES;
  document.getElementById('sc_add_processo').insertAdjacentHTML('beforeend',
    `<span class="seq-estacoes${cheias ? ' cheia' : ''}">${st.seq.length} de ${SEQ_MAX_ESTACOES} estações</span>`);

  const tbody = document.getElementById('sc_body');
  if (!st.seq.length) {
    tbody.innerHTML = '<tr class="seq-empty"><td colspan="12">Nenhuma cor na sequência. Clique nas cores acima, na ordem da máquina.</td></tr>';
    return;
  }
  const inp = (i, k, v, type) => `<input type="${type || 'text'}" step="any" value="${seqEsc(v ?? '')}" oninput="scSet(${i},'${k}',this.value)">`;
  const acoes = i => `<td class="seq-actions">
        <button type="button" class="btn-secondary" onclick="scMover(${i},-1)" title="Subir"><i class="fas fa-arrow-up"></i></button>
        <button type="button" class="btn-secondary" onclick="scMover(${i},1)" title="Descer"><i class="fas fa-arrow-down"></i></button>
        <button type="button" class="btn-danger" onclick="scRemover(${i})" title="Remover"><i class="fas fa-times"></i></button>
      </td>`;
  tbody.innerHTML = st.seq.map((s, i) => {
    if (s.tipo === 'vazia') return `<tr draggable="true" data-i="${i}" class="seq-row-vazia">
      <td class="seq-hide-m"><i class="fas fa-grip-vertical seq-drag"></i></td>
      <td data-label="Estação" class="seq-hide-m"><span class="seq-num">${i + 1}</span></td>
      <td data-label="Cor" class="cor-cell"><span class="seq-cor"><span class="seq-num seq-mobile">${i + 1}</span>
        <span class="color-sample seq-sw-vazia"></span>ESTAÇÃO VAZIA</span></td>
      <td class="seq-hide-m" colspan="8" style="text-align:center">${SEQ_DASH}</td>
      ${acoes(i)}</tr>`;
    const lab = s.tipo === 'especial' ? seqLab(s, st.especiais) : null;
    const labCell = (v, l) => `<td data-label="${l}" class="${lab ? '' : 'seq-hide-m'}">${lab ? Number(v).toFixed(2) : SEQ_DASH}</td>`;
    return `<tr draggable="true" data-i="${i}">
      <td class="seq-hide-m"><i class="fas fa-grip-vertical seq-drag"></i></td>
      <td data-label="Estação" class="seq-hide-m"><span class="seq-num">${i + 1}</span></td>
      <td data-label="Cor" class="cor-cell"><span class="seq-cor"><span class="seq-num seq-mobile">${i + 1}</span>
        <span class="color-sample" style="background:${seqSwatch(s, st.especiais)}"></span>${seqEsc(s.cor)}</span>
        ${s.tipo === 'especial' && !lab ? '<span class="seq-lab">sem Lab cadastrado</span>' : ''}</td>
      ${labCell(lab?.l, 'L')}${labCell(lab?.a, 'A')}${labCell(lab?.b, 'B')}
      <td data-label="Densidade" class="${s.tipo === 'branco' ? 'seq-hide-m' : ''}">${s.tipo === 'branco' ? SEQ_DASH : inp(i, 'dens_target', s.dens_target, 'number')}</td>
      <td data-label="% Ganho Pontos" class="${s.tipo === 'processo' ? '' : 'seq-hide-m'}">${s.tipo === 'processo' ? inp(i, 'tva_target', s.tva_target, 'number') : SEQ_DASH}</td>
      <td data-label="Anilox">${inp(i, 'anilox', s.anilox)}</td>
      <td data-label="Nº">${inp(i, 'anilox_num', s.anilox_num)}</td>
      <td data-label="Dupla Face">${inp(i, 'dupla_face', s.dupla_face)}</td>
      ${acoes(i)}</tr>`;
  }).join('');

  tbody.querySelectorAll('tr[draggable]').forEach(tr => {
    tr.addEventListener('dragstart', () => { scDragIdx = +tr.dataset.i; tr.classList.add('seq-dragging'); });
    tr.addEventListener('dragend', () => tr.classList.remove('seq-dragging'));
    tr.addEventListener('dragover', e => { e.preventDefault(); tr.classList.add('seq-drop'); });
    tr.addEventListener('dragleave', () => tr.classList.remove('seq-drop'));
    tr.addEventListener('drop', e => {
      e.preventDefault();
      const to = +tr.dataset.i;
      if (scDragIdx !== null && scDragIdx !== to) {
        const [m] = scState.seq.splice(scDragIdx, 1);
        scState.seq.splice(to, 0, m);
      }
      scDragIdx = null;
      scRender();
    });
  });
}

async function scSalvar() {
  const st = scState;
  if (!st) return;
  // estações vazias no fim não significam nada: descarta
  while (st.seq.length && st.seq[st.seq.length - 1].tipo === 'vazia') st.seq.pop();
  if (!st.seq.length) { scRender(); seqMsg('sc_save_msg', 'Adicione pelo menos uma cor na sequência.', 'var(--danger)'); return; }
  if (st.seq.length > SEQ_MAX_ESTACOES) { seqMsg('sc_save_msg', `A sequência passa de ${SEQ_MAX_ESTACOES} estações.`, 'var(--danger)'); return; }

  st.opac = { obj: seqNum(document.getElementById('sc_opac_obj').value), min: seqNum(document.getElementById('sc_opac_min').value), max: seqNum(document.getElementById('sc_opac_max').value) };
  const btn = document.getElementById('sc_save_btn');
  btn.disabled = true;
  seqMsg('sc_save_msg', 'Salvando...', 'var(--primary)');

  try {
    // 1) cabeçalho (cria ou atualiza)
    const { error: e1 } = await sb.from('sequencia_produto').upsert({
      product_code: st.code, opac_obj: st.opac.obj, opac_min: st.opac.min, opac_max: st.opac.max,
      dens_tol: st.tol.dens, tva_tol: st.tol.tva, updated_at: new Date().toISOString(),
    }, { onConflict: 'product_code' });
    if (e1) throw e1;

    // 2) cores: atualiza posição a posição (não apaga antes de gravar)
    const rows = st.seq.map((s, i) => ({ s, estacao: i + 1 })).filter(x => x.s.tipo !== 'vazia').map(({ s, estacao }) => ({
      product_code: st.code, seq: estacao, tipo: s.tipo, cor: s.cor,
      product_color_id: s.tipo === 'especial' ? (s.product_color_id || null) : null,
      dens_target: s.tipo === 'branco' ? null : seqNum(s.dens_target),
      tva_target: s.tipo === 'processo' ? seqNum(s.tva_target) : null,
      anilox: String(s.anilox || '').trim() || null,
      anilox_num: String(s.anilox_num || '').trim() || null,
      dupla_face: String(s.dupla_face || '').trim() || null,
    }));
    const { error: e2 } = await sb.from('sequencia_cores').upsert(rows, { onConflict: 'product_code,seq' });
    if (e2) throw e2;

    // 3) remove estações que ficaram sem cor (sequência menor ou estação agora vazia)
    const { error: e3 } = await sb.from('sequencia_cores').delete().eq('product_code', st.code)
      .not('seq', 'in', `(${rows.map(r => r.seq).join(',')})`);
    if (e3) throw e3;

    st.origem = 'banco';
    seqMsg('sc_msg', '');
    const vazias = st.seq.length - rows.length;
    seqMsg('sc_save_msg', `<i class="fas fa-check-circle"></i> Sequência do produto ${seqEsc(st.code)} salva (${rows.length} cores${vazias ? `, ${vazias} ${vazias > 1 ? 'estações vazias' : 'estação vazia'}` : ''}).`, 'var(--success)');
    scRender();
    scCarregarLista();
  } catch (e) {
    console.error('Erro ao salvar sequência:', e);
    seqMsg('sc_save_msg', 'Erro ao salvar: ' + seqEsc(e.message), 'var(--danger)');
  } finally {
    btn.disabled = false;
  }
}

async function scCarregarLista() {
  const tbody = document.getElementById('sc_list_body');
  tbody.innerHTML = '<tr><td colspan="4" style="text-align:center">Carregando...</td></tr>';
  try {
    const [cabs, cores] = await Promise.all([
      seqBuscarPaginado(() => sb.from('sequencia_produto').select('*').order('product_code')),
      seqBuscarPaginado(() => sb.from('sequencia_cores').select('product_code,seq,tipo,cor,product_color_id').order('product_code').order('seq')),
    ]);
    const porProduto = {};
    cores.forEach(c => (porProduto[c.product_code] = porProduto[c.product_code] || []).push(c));
    scLista = cabs.map(c => ({ product_code: c.product_code, cab: c, cores: porProduto[c.product_code] || [] }));
    scRenderLista();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--danger)">Erro: ${seqEsc(e.message)}</td></tr>`;
  }
}

function scRenderLista() {
  const tbody = document.getElementById('sc_list_body');
  const f = (document.getElementById('sc_list_filter').value || '').trim().toLowerCase();
  const lista = scLista.filter(p => !f || p.product_code.toLowerCase().includes(f) || (productDescriptions[p.product_code] || '').toLowerCase().includes(f));
  if (!lista.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center">${scLista.length ? 'Nenhuma sequência encontrada para o filtro.' : 'Nenhuma sequência cadastrada ainda.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = lista.map(p => `<tr>
      <td><strong>${seqEsc(p.product_code)}</strong></td>
      <td><small>${seqEsc(productDescriptions[p.product_code] || '-')}</small></td>
      <td>${seqComVazias(p.cores).map(c => c.tipo === 'vazia'
          ? `<span class="seq-mini-sw seq-sw-vazia" title="${c.seq}. estação vazia"></span>`
          : `<span class="seq-mini-sw" title="${seqEsc(c.seq + '. ' + c.cor)}" style="background:${seqSwatchById(c, p.product_code)}"></span>`).join('')}
        <small style="margin-left:6px">${p.cores.length} cores</small></td>
      <td class="seq-list-actions">
        <button class="btn-small" onclick="scCarregar(${seqEsc(JSON.stringify(p.product_code))}); window.scrollTo({top:0,behavior:'smooth'})"><i class="fas fa-edit"></i> Editar</button>
        <button class="btn-small btn-danger" onclick="scExcluir(${seqEsc(JSON.stringify(p.product_code))})"><i class="fas fa-trash"></i> Remover</button>
      </td></tr>`).join('');
}

async function scExcluir(code) {
  if (!confirm(`Remover a sequência de cores do produto ${code}?\n(Os apontamentos já feitos não são apagados.)`)) return;
  try {
    const { error: e1 } = await sb.from('sequencia_cores').delete().eq('product_code', code);
    if (e1) throw e1;
    const { error: e2 } = await sb.from('sequencia_produto').delete().eq('product_code', code);
    if (e2) throw e2;
    if (scState && scState.code === code) { scState = null; document.getElementById('sc_editor').style.display = 'none'; seqMsg('sc_msg', ''); }
    scCarregarLista();
  } catch (e) {
    alert('Erro ao remover: ' + e.message);
  }
}

// ============================================================================
// APONTAMENTO SEQUÊNCIA DE CORES
// ============================================================================
async function saCarregar() {
  const code = document.getElementById('sa_code').value.trim();
  const area = document.getElementById('sa_area');
  const descEl = document.getElementById('sa_desc');
  seqMsg('sa_msg', '');
  saState = null;
  area.style.display = 'none';
  if (!code) { descEl.textContent = ''; seqMsg('sa_info', 'Insira o código do produto para carregar a sequência de cores.', 'var(--text-light)'); return; }

  descEl.textContent = 'Buscando...';
  try {
    const [salvo, especiais] = await Promise.all([seqLerSequencia(code), seqCoresDoProduto(code)]);
    descEl.textContent = productDescriptions[code] || '';
    if (!salvo || !salvo.seq.length) {
      seqMsg('sa_info', `Sequência de cores não cadastrada para o código <b>${seqEsc(code)}</b>.
        <br><button class="seq-small-btn" style="margin-top:10px" onclick="seqAbrirCadastro(${seqEsc(JSON.stringify(code))})">Abrir no Cadastro Sequência</button>`, 'var(--danger)');
      return;
    }
    const seqEstacoes = seqComVazias(salvo.seq);   // inclui as estações vazias (números que faltam)
    saState = {
      code, especiais, seq: seqEstacoes,
      ordem: seqEstacoes.map((_, i) => i),   // ordem real em que rodou (índices de seq); começa = cadastro
      opac: { obj: salvo.cab.opac_obj, min: salvo.cab.opac_min, max: salvo.cab.opac_max },
      tol: { dens: salvo.cab.dens_tol ?? SEQ_TOL_PADRAO.dens, tva: salvo.cab.tva_tol ?? SEQ_TOL_PADRAO.tva },
    };
    seqMsg('sa_info', '');
    saRender();
    area.style.display = 'block';
  } catch (e) {
    console.error('Erro ao carregar apontamento:', e);
    descEl.textContent = '';
    seqMsg('sa_info', 'Erro ao buscar sequência: ' + seqEsc(e.message), 'var(--danger)');
  }
}

function seqAbrirCadastro(code) {
  showTab('seq-cadastro');
  scCarregar(code);
}

function saRender() {
  const st = saState;
  // aviso de ordem (criado uma vez, acima da tabela)
  if (!document.getElementById('sa_ordem_msg')) {
    const box = document.createElement('div');
    box.id = 'sa_ordem_msg';
    box.className = 'seq-ordem-msg';
    const tabela = document.getElementById('sa_body').closest('.table-container');
    tabela.parentNode.insertBefore(box, tabela);
  }
  const setas = i => `<span class="seq-mover"><button type="button" title="Rodou antes" onclick="saMover(${i},-1)">▲</button><button type="button" title="Rodou depois" onclick="saMover(${i},1)">▼</button></span>`;
  document.getElementById('sa_body').innerHTML = st.ordem.map(i => { const s = st.seq[i];
    if (s.tipo === 'vazia') return `<tr id="sa_row_${i}" class="seq-row-vazia">
      <td data-label="Estação" class="seq-hide-m"><div class="seq-pos"><span class="seq-num" id="sa_pos_${i}"></span>${setas(i)}</div><div class="seq-cad" id="sa_cad_${i}"></div></td>
      <td data-label="Cor" class="cor-cell"><span class="seq-cor"><span class="seq-num seq-mobile" id="sa_posm_${i}"></span>
        <span class="color-sample seq-sw-vazia"></span><span class="seq-nome">ESTAÇÃO VAZIA<small class="seq-cad seq-mobile" id="sa_cadm_${i}"></small></span><span class="seq-mobile seq-mover-m">${setas(i)}</span></span></td>
      <td class="seq-hide-m" colspan="5" style="text-align:center">${SEQ_DASH}</td>
      <td class="seq-hide-m status-cell" id="sa_st_${i}">—</td>
    </tr>`;
    return `<tr id="sa_row_${i}">
      <td data-label="Estação" class="seq-hide-m"><div class="seq-pos"><span class="seq-num" id="sa_pos_${i}"></span>${setas(i)}</div><div class="seq-cad" id="sa_cad_${i}"></div></td>
      <td data-label="Cor" class="cor-cell"><span class="seq-cor"><span class="seq-num seq-mobile" id="sa_posm_${i}"></span>
        <span class="color-sample" style="background:${seqSwatch(s, st.especiais)}"></span><span class="seq-nome">${seqEsc(s.cor)}<small class="seq-cad seq-mobile" id="sa_cadm_${i}"></small></span><span class="seq-mobile seq-mover-m">${setas(i)}</span></span></td>
      <td data-label="Densidade" class="${s.tipo === 'branco' ? 'seq-hide-m' : ''}">${s.tipo === 'branco' ? SEQ_DASH
        : `<span class="seq-padrao">Padrão ${seqF(s.dens_target, 2)}</span><input type="number" step="0.01" data-i="${i}" data-k="dens" placeholder="0.00" oninput="saAvaliar()">`}</td>
      <td data-label="% Ganho Pontos" class="${s.tipo === 'processo' ? '' : 'seq-hide-m'}">${s.tipo !== 'processo' ? SEQ_DASH
        : `<span class="seq-padrao">Padrão ${seqF(s.tva_target, 0)}%</span><input type="number" step="0.1" data-i="${i}" data-k="tva" placeholder="%" oninput="saAvaliar()">`}</td>
      <td data-label="Anilox" class="seq-hide-m">${seqEsc(s.anilox || '—')}</td>
      <td data-label="Nº" class="seq-hide-m">${seqEsc(s.anilox_num || '—')}</td>
      <td data-label="Dupla Face" class="seq-hide-m">${seqEsc(s.dupla_face || '—')}</td>
      <td data-label="Anilox / Nº / D. Face" class="seq-mobile">${seqEsc(s.anilox || '—')} / ${seqEsc(s.anilox_num || '—')} / ${seqEsc(s.dupla_face || '—')}</td>
      <td data-label="Status" class="status-cell" id="sa_st_${i}">—</td>
    </tr>`; }).join('');
  saAtualizarOrdem();

  const temBranco = st.seq.some(s => s.tipo === 'branco');
  document.getElementById('sa_props').style.display = temBranco ? 'block' : 'none';
  document.getElementById('sa_opac_obj').textContent = seqF(st.opac.obj, 0) + '%';
  document.getElementById('sa_opac_min').textContent = seqF(st.opac.min, 0) + '%';
  document.getElementById('sa_opac_max').textContent = seqF(st.opac.max, 0) + '%';
  document.getElementById('sa_opac').value = '';

  // Enter passa para o próximo campo de medição
  const campos = [...document.querySelectorAll('#sa_body input'), ...(temBranco ? [document.getElementById('sa_opac')] : [])];
  campos.forEach((el, k) => el.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); if (campos[k + 1]) campos[k + 1].focus(); else el.blur(); }
  });
  saAvaliar();
}

// Muda a posição real de uma cor. Move as linhas no lugar (mantém o que já foi digitado).
function saMover(i, d) {
  const o = saState.ordem, p = o.indexOf(i), j = p + d;
  if (p < 0 || j < 0 || j >= o.length) return;
  [o[p], o[j]] = [o[j], o[p]];
  const tbody = document.getElementById('sa_body');
  o.forEach(k => tbody.appendChild(document.getElementById(`sa_row_${k}`)));
  saAtualizarOrdem();
}
function saRestaurarOrdem() {
  saState.ordem.sort((a, b) => a - b);
  const tbody = document.getElementById('sa_body');
  saState.ordem.forEach(k => tbody.appendChild(document.getElementById(`sa_row_${k}`)));
  saAtualizarOrdem();
}
// Cores cuja posição real é diferente da do cadastro
function saForaSequencia() {
  const st = saState;
  return st.ordem.map((i, p) => ({ cor: st.seq[i].cor, tipo: st.seq[i].tipo, cad: st.seq[i].seq, real: p + 1, i }))
    .filter(x => x.tipo !== 'vazia' && x.cad !== x.real);
}
function saAtualizarOrdem() {
  const st = saState;
  st.ordem.forEach((i, p) => {
    const s = st.seq[i], fora = s.tipo !== 'vazia' && s.seq !== p + 1;
    document.getElementById(`sa_pos_${i}`).textContent = p + 1;
    document.getElementById(`sa_posm_${i}`).textContent = p + 1;
    const cad = fora ? `cadastro: ${s.seq}ª` : '';
    document.getElementById(`sa_cad_${i}`).textContent = cad;
    document.getElementById(`sa_cadm_${i}`).textContent = cad;
    document.getElementById(`sa_row_${i}`).classList.toggle('seq-fora', fora);
  });
  const fora = saForaSequencia();
  const box = document.getElementById('sa_ordem_msg');
  if (!fora.length) {
    box.className = 'seq-ordem-msg';
    box.innerHTML = '<i class="fas fa-sort"></i> Ordem do cadastro. Se alguma cor rodou em outra posição, ajuste com ▲▼.';
  } else {
    box.className = 'seq-ordem-msg alerta';
    box.innerHTML = `<i class="fas fa-exclamation-triangle"></i> <b>Fora da sequência cadastrada:</b> `
      + fora.map(x => `${seqEsc(x.cor)} (cadastro ${x.cad}ª → rodou ${x.real}ª)`).join('; ')
      + ` <button type="button" class="seq-small-btn btn-secondary" onclick="saRestaurarOrdem()">Voltar à ordem do cadastro</button>`;
  }
}

function seqStatusCell(el, st) {
  if (!el) return;
  el.className = 'status-cell' + (st === 'ok' ? ' status-aprovado' : st === 'bad' ? ' status-reprovado' : '');
  el.textContent = st === 'ok' ? 'APROVADO' : st === 'bad' ? 'REPROVADO' : '—';
}

// Avalia os valores digitados. Retorna { preenchidos, falhas[], medicoes[], opacidade }
function saAvaliar() {
  const st = saState;
  if (!st) return null;
  const r = { preenchidos: 0, falhas: [], medicoes: [], opacidade: null };
  const iBranco = st.seq.findIndex(s => s.tipo === 'branco');

  // opacidade
  let opStatus = '';
  if (iBranco >= 0) {
    const el = document.getElementById('sa_opac');
    const v = seqNum(el.value);
    el.classList.remove('ok', 'bad');
    if (v !== null) {
      r.preenchidos++; r.opacidade = v;
      opStatus = seqIn(v, st.opac.min, st.opac.max) ? 'ok' : 'bad';
      el.classList.add(opStatus);
      if (opStatus === 'bad') r.falhas.push('OPACIDADE');
    }
    seqStatusCell(document.getElementById('sa_opac_st'), opStatus);
  }

  st.ordem.forEach((i, pos) => {
    const s = st.seq[i];
    const med = {
      seq: pos + 1,              // posição em que realmente rodou
      seq_padrao: s.seq,         // posição no cadastro
      cor: s.cor, tipo: s.tipo, product_color_id: s.product_color_id ?? null,
      dens_padrao: s.dens_target ?? null, dens_medido: null,
      tva_padrao: s.tva_target ?? null, tva_medido: null,
      anilox: s.anilox ?? null, anilox_num: s.anilox_num ?? null, dupla_face: s.dupla_face ?? null, status: null,
    };
    if (s.tipo === 'vazia') {      // registra a estação vazia para os resultados mostrarem a máquina como estava
      r.medicoes.push({ seq: pos + 1, seq_padrao: s.seq, cor: 'VAZIA', tipo: 'vazia', status: null });
      return;
    }
    if (s.tipo === 'branco') {
      med.status = opStatus === 'ok' ? 'APROVADO' : opStatus === 'bad' ? 'REPROVADO' : null;
      seqStatusCell(document.getElementById(`sa_st_${i}`), opStatus);
      r.medicoes.push(med);
      return;
    }
    let preenchidos = 0, passou = true;
    document.querySelectorAll(`#sa_row_${i} input[data-k]`).forEach(el => {
      el.classList.remove('ok', 'bad');
      const v = seqNum(el.value);
      if (v === null) return;
      preenchidos++;
      let ok;
      if (el.dataset.k === 'dens') {
        med.dens_medido = v;
        ok = s.dens_target == null || seqIn(v, s.dens_target - st.tol.dens, s.dens_target + st.tol.dens);
      } else {
        med.tva_medido = v;
        ok = s.tva_target == null || seqIn(v, s.tva_target - st.tol.tva, s.tva_target + st.tol.tva);
      }
      el.classList.add(ok ? 'ok' : 'bad');
      if (!ok) passou = false;
    });
    r.preenchidos += preenchidos;
    const stt = !preenchidos ? '' : passou ? 'ok' : 'bad';
    med.status = stt === 'ok' ? 'APROVADO' : stt === 'bad' ? 'REPROVADO' : null;
    seqStatusCell(document.getElementById(`sa_st_${i}`), stt);
    if (stt === 'bad') r.falhas.push(s.cor);
    r.medicoes.push(med);
  });
  return r;
}

async function saSalvar() {
  const code = document.getElementById('sa_code').value.trim();
  const op = document.getElementById('sa_op').value.trim();
  const bobina = document.getElementById('sa_bobina').value.trim();
  seqMsg('sa_msg', '');

  if (!code || !op || !bobina) { seqMsg('sa_msg', 'Erro: Produto, OP e ID da Bobina são obrigatórios para salvar a inspeção.', 'var(--danger)'); return; }
  if (!saState || saState.code !== code) { seqMsg('sa_msg', 'Carregue a sequência do produto antes de salvar.', 'var(--danger)'); return; }

  const r = saAvaliar();
  if (!r || !r.preenchidos) { seqMsg('sa_msg', 'Nenhum valor medido informado para verificação.', 'var(--text-light)'); return; }

  const btn = document.getElementById('sa_save_btn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> SALVANDO...';

  const matricula = document.getElementById('sa_matricula').value.trim() || null;
  const registro = {
    product_code: code,
    op_number: op,
    bobina_filha_id: bobina,
    matricula,
    colorista: matricula && coloristasDb[matricula] ? coloristasDb[matricula].nome : null,
    status_geral: r.falhas.length ? 'REPROVADO' : 'APROVADO',
    opacidade_medido: r.opacidade,
    observacao: document.getElementById('sa_obs').value.trim() || null,
    justification: null,
    medicoes: r.medicoes,
  };

  try {
    if (registro.status_geral === 'REPROVADO') {
      const anterior = await checkLastInspectionStatus('apontamento_sequencia', code, op);
      if (anterior === 'REPROVADO') {
        registro.justification = await showRequiredJustificationModal(
          '🚨 SEGUNDA REPROVAÇÃO DE PROCESSO!',
          'Esta OP já teve uma reprovação anterior. Descreva a ação tomada para corrigir os valores de Densidade / Ganho de Ponto / Opacidade:'
        );
      }
    }

    const { error } = await sb.from('apontamento_sequencia').insert([registro]);
    if (error) throw error;

    const foraSeq = saForaSequencia();
    seqMsg('sa_msg', `<i class="fas fa-check-circle"></i> INSPEÇÃO SALVA COM SUCESSO! Status: ${registro.status_geral}${r.falhas.length ? ' (' + seqEsc(r.falhas.join(', ')) + ')' : ''}`
      + (foraSeq.length ? `<br><span style="color:var(--warning)"><i class="fas fa-exclamation-triangle"></i> Registrado fora da sequência: ${seqEsc(foraSeq.map(x => x.cor).join(', '))}</span>` : ''),
      registro.status_geral === 'APROVADO' ? 'var(--success)' : 'var(--danger)');

    // limpa as medições para a próxima bobina (mantém produto e OP)
    document.querySelectorAll('#sa_body input, #sa_opac').forEach(el => { el.value = ''; el.classList.remove('ok', 'bad'); });
    document.getElementById('sa_obs').value = '';
    document.getElementById('sa_bobina').value = '';
    if (!document.getElementById('sa_fixarmatricula').checked) {
      document.getElementById('sa_matricula').value = '';
      document.getElementById('sa_colorista_nome').textContent = '';
      saveOpState();
    }
    saAvaliar();
  } catch (e) {
    console.error('Erro ao salvar apontamento:', e);
    seqMsg('sa_msg', '<i class="fas fa-exclamation-triangle"></i> FALHA AO SALVAR: ' + seqEsc(e.message), 'var(--danger)');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-check-double"></i> VERIFICAR E SALVAR INSPEÇÃO';
  }
}

// ============================================================================
// RESULTADOS (apontamentos novos + histórico do CMYK antigo)
// ============================================================================
function seqNormalizarNovo(r) {
  return {
    origem: 'novo', id: r.id, created_at: r.created_at,
    produto: r.product_code, product_code: r.product_code, op_number: r.op_number,
    bobina_filha_id: r.bobina_filha_id, matricula: r.matricula, colorista: r.colorista,
    status_geral: r.status_geral, opacidade_medido: r.opacidade_medido,
    observacao: r.observacao, justification: r.justification,
    medicoes: Array.isArray(r.medicoes) ? r.medicoes : (typeof r.medicoes === 'string' ? JSON.parse(r.medicoes) : []),
  };
}
function seqNormalizarLegado(r) {
  let meds = [];
  try { meds = typeof r.medicoes_json === 'string' ? JSON.parse(r.medicoes_json) : (r.medicoes_json || []); } catch (e) { meds = []; }
  if (!meds.length) {
    meds = [['Cyan', 'c'], ['Magenta', 'm'], ['Yellow', 'y'], ['Black', 'k']]
      .map(([cor, x]) => ({ cor, dens: r[`densidade_${x}_medido`], tva: r[`tva_${x}_medido`] }))
      .filter(m => m.dens != null || m.tva != null);
  }
  const code = String(r.produto || '').split('-')[0].trim();
  return {
    origem: 'legado', id: r.id, created_at: r.created_at,
    produto: code, product_code: code, op_number: r.op_number,
    bobina_filha_id: r.bobina_filha_id, matricula: r.matricula, colorista: r.colorista,
    status_geral: r.status_geral, opacidade_medido: r.opacidade_branco_medido,
    observacao: null, justification: r.justification,
    medicoes: meds.map((m, i) => ({
      seq: null, cor: SEQ_LEGADO_MAP[m.cor] || String(m.cor || '').toUpperCase(),
      tipo: SEQ_LEGADO_MAP[m.cor] ? 'processo' : 'especial',
      dens_padrao: null, dens_medido: m.dens ?? null, tva_padrao: null, tva_medido: m.tva ?? null,
      anilox: null, anilox_num: m.anilox ?? null, dupla_face: m.dupla ?? null, status: null,
    })),
  };
}

// Busca os dois históricos já no mesmo formato. Usado pelos Resultados, Relatório e Laudo.
async function seqBuscarApontamentos({ inicio, fim, termo, op, asc } = {}) {
  const termoLimpo = termo ? termo.replace(/[,()]/g, ' ').trim() : '';
  const filtrar = (q, colProduto) => {
    if (inicio) q = q.gte('created_at', inicio);
    if (fim) q = q.lte('created_at', fim);
    if (op != null) q = q.eq('op_number', String(op));
    if (termoLimpo) q = q.or(`${colProduto}.ilike.%${termoLimpo}%,op_number.ilike.%${termoLimpo}%`);
    return q.order('created_at', { ascending: !!asc });
  };
  const [novos, antigos] = await Promise.all([
    seqBuscarPaginado(() => filtrar(sb.from('apontamento_sequencia').select('*'), 'product_code')),
    seqBuscarPaginado(() => filtrar(sb.from('inspecoes_processo').select('*'), 'produto')),
  ]);
  const todos = [...novos.map(seqNormalizarNovo), ...antigos.map(seqNormalizarLegado)];
  todos.sort((a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at)) * (asc ? 1 : -1));
  return todos;
}

async function srBuscar() {
  const tbody = document.getElementById('sr_body');
  tbody.innerHTML = '<tr><td colspan="11" style="text-align:center">Buscando dados...</td></tr>';
  const ini = document.getElementById('sr_inicio').value;
  const fim = document.getElementById('sr_fim').value;
  try {
    srDados = await seqBuscarApontamentos({
      inicio: ini ? new Date(ini + 'T00:00:00').toISOString() : null,
      fim: fim ? new Date(fim + 'T23:59:59.999').toISOString() : null,
      termo: document.getElementById('sr_termo').value.trim(),
    });
    srRender();
  } catch (e) {
    console.error('Erro ao buscar resultados:', e);
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;color:var(--danger)">Erro: ${seqEsc(e.message)}</td></tr>`;
  }
}
function srLimpar() {
  ['sr_termo', 'sr_inicio', 'sr_fim'].forEach(id => document.getElementById(id).value = '');
  srBuscar();
}

function srRender() {
  const tbody = document.getElementById('sr_body');
  if (!srDados.length) { tbody.innerHTML = '<tr><td colspan="11" style="text-align:center">Nenhuma inspeção encontrada.</td></tr>'; return; }
  tbody.innerHTML = srDados.map((r, i) => {
    const fora = r.medicoes.filter(m => m.status === 'REPROVADO').map(m => m.tipo === 'branco' ? 'OPACIDADE' : m.cor);
    return `<tr>
      <td>${seqData(r.created_at)}</td>
      <td>${seqEsc(r.op_number || '-')}</td>
      <td><b>${seqEsc(r.produto || '-')}</b>${r.origem === 'legado' ? ' <span class="seq-tag-legado">CMYK antigo</span>' : ''}</td>
      <td><small>${seqEsc(productDescriptions[r.product_code] || '-')}</small></td>
      <td class="seq-seq-cell">${srSequenciaHtml(r)}</td>
      <td>${seqEsc(r.bobina_filha_id || '-')}</td>
      <td><small>${seqEsc(r.colorista || r.matricula || '-')}</small></td>
      <td class="status-cell ${r.status_geral === 'APROVADO' ? 'status-aprovado' : 'status-reprovado'}">${seqEsc(r.status_geral || '-')}</td>
      <td>${seqEsc(fora.join(', ') || '—')}</td>
      <td class="seq-obs">${seqEsc(r.observacao || '')}${r.justification ? `<br><em>Justificativa: ${seqEsc(r.justification)}</em>` : ''}${!r.observacao && !r.justification ? '—' : ''}</td>
      <td><button class="seq-small-btn btn-secondary" onclick="srDetalhe(${i}, this)">Ver</button></td>
    </tr>
    <tr id="sr_det_${i}" class="seq-detail" style="display:none"><td colspan="11"></td></tr>`;
  }).join('');
}

// Sequência usada no apontamento, na ordem da máquina (o que foi gravado em medicoes)
function srSequenciaHtml(r) {
  if (!r.medicoes || !r.medicoes.length) return '—';
  const meds = [...r.medicoes].sort((a, b) => (a.seq ?? 999) - (b.seq ?? 999));
  const fora = meds.filter(srForaSeq);
  return '<div class="seq-chips">' + meds.map(m => {
    if (m.tipo === 'vazia') return `<span class="seq-chip vazia" title="${m.seq}ª - estação vazia"><b>${m.seq}</b><span class="seq-mini-sw seq-sw-vazia"></span>vazia</span>`;
    const sw = seqSwatchById({ tipo: m.tipo, cor: m.cor, product_color_id: m.product_color_id }, r.product_code);
    const titulo = `${m.seq != null ? m.seq + 'ª - ' : ''}${m.cor}${srForaSeq(m) ? ` - fora da sequência (cadastro ${m.seq_padrao}ª)` : ''}${m.status ? ' - ' + m.status : ''}`;
    const cls = (m.status === 'REPROVADO' ? ' bad' : '') + (srForaSeq(m) ? ' fora' : '');
    return `<span class="seq-chip${cls}" title="${seqEsc(titulo)}">${m.seq != null ? `<b>${m.seq}</b>` : ''}<span class="seq-mini-sw" style="background:${sw}"></span>${seqEsc(m.cor)}</span>`;
  }).join('') + '</div>'
    + (fora.length ? `<div class="seq-fora-msg"><i class="fas fa-exclamation-triangle"></i> Fora da sequência: ${fora.map(m => `${seqEsc(m.cor)} (cad. ${m.seq_padrao}ª → ${m.seq}ª)`).join('; ')}</div>` : '');
}
function srForaSeq(m) { return m.tipo !== 'vazia' && m.seq_padrao != null && m.seq != null && m.seq !== m.seq_padrao; }

function srDetalhe(i, btn) {
  const tr = document.getElementById(`sr_det_${i}`);
  if (tr.style.display !== 'none') { tr.style.display = 'none'; btn.textContent = 'Ver'; return; }
  const r = srDados[i];
  const linhas = [...r.medicoes].sort((a, b) => (a.seq ?? 999) - (b.seq ?? 999)).map(m => m.tipo === 'vazia'
    ? `<tr class="seq-row-vazia"><td class="d">${m.seq}</td><td style="text-align:left"><span class="seq-cor"><span class="color-sample seq-sw-vazia" style="width:16px;height:16px"></span>ESTAÇÃO VAZIA</span></td><td colspan="6" class="d">—</td></tr>`
    : `<tr>
      <td class="d">${m.seq ?? '—'}${srForaSeq(m) ? ` <small style="color:var(--warning)">(cad. ${m.seq_padrao}ª)</small>` : ''}</td>
      <td style="text-align:left"><span class="seq-cor"><span class="color-sample" style="width:16px;height:16px;background:${seqSwatchById({ tipo: m.tipo, cor: m.cor, product_color_id: m.product_color_id }, r.product_code)}"></span>${seqEsc(m.cor)}</span></td>
      <td class="d">${m.tipo === 'branco' ? '—' : `${seqF(m.dens_medido, 2)} <small style="color:var(--text-light)">/ ${seqF(m.dens_padrao, 2)}</small>`}</td>
      <td class="d">${m.tipo !== 'processo' ? '—' : `${seqF(m.tva_medido, 1)}% <small style="color:var(--text-light)">/ ${seqF(m.tva_padrao, 0)}%</small>`}</td>
      <td class="d">${seqEsc(m.anilox ?? '—')}</td><td class="d">${seqEsc(m.anilox_num ?? '—')}</td><td class="d">${seqEsc(m.dupla_face ?? '—')}</td>
      <td class="d status-cell ${m.status === 'APROVADO' ? 'status-aprovado' : m.status === 'REPROVADO' ? 'status-reprovado' : ''}">${m.status || '—'}</td>
    </tr>`).join('');
  tr.firstElementChild.innerHTML = `<div class="table-container" style="margin-top:0"><table>
      <thead><tr><th>Estação</th><th>Cor</th><th>Densidade (medido / padrão)</th><th>% Ganho (medido / padrão)</th><th>Anilox</th><th>Nº</th><th>Dupla Face</th><th>Status</th></tr></thead>
      <tbody>${linhas || '<tr><td colspan="8" style="text-align:center">Sem medições.</td></tr>'}</tbody></table></div>
      <div style="margin-top:8px;font-family:var(--font-mono);font-size:.8rem">Opacidade do branco: <b>${seqF(r.opacidade_medido, 1)}%</b></div>`;
  tr.style.display = '';
  btn.textContent = 'Ocultar';
}

// ============================================================================
// RELATÓRIO GERENCIAL e LAUDO (chamados pelo index.js)
// ============================================================================
// Mantém o formato antigo esperado pelo renderUnifiedDashboard (op_number, produto, status_geral)
async function fetchProcessReportData(sdISO, edISO, opFilter) {
  return seqBuscarApontamentos({ inicio: sdISO, fim: edISO, op: opFilter, asc: true });
}

async function seqLaudoProcessoHtml(processData, productCode) {
  if (!processData.length) return '';
  const sequencia = await seqLerSequencia(productCode).catch(() => null);
  const tol = sequencia ? { dens: sequencia.cab.dens_tol ?? SEQ_TOL_PADRAO.dens, tva: sequencia.cab.tva_tol ?? SEQ_TOL_PADRAO.tva } : SEQ_TOL_PADRAO;

  // padrões: da sequência nova; se não houver, do cadastro CMYK antigo
  const padroes = {};
  let opac = null;
  if (sequencia) {
    sequencia.seq.forEach(s => padroes[s.cor] = { seq: s.seq, tipo: s.tipo, dens: s.dens_target, tva: s.tva_target });
    opac = { obj: sequencia.cab.opac_obj, min: sequencia.cab.opac_min, max: sequencia.cab.opac_max };
  } else {
    const leg = await seqLerLegado(productCode).catch(() => null);
    if (leg) {
      leg.seq.forEach((s, i) => padroes[s.cor] = { seq: i + 1, tipo: s.tipo, dens: s.dens_target, tva: s.tva_target });
      opac = leg.opac;
    }
  }

  // agrupa medições por cor
  const porCor = {};
  processData.forEach(r => r.medicoes.forEach(m => {
    if (m.tipo === 'branco' || m.tipo === 'vazia') return;
    const g = porCor[m.cor] = porCor[m.cor] || { cor: m.cor, tipo: m.tipo, dens: [], tva: [], densPad: null, tvaPad: null };
    if (m.dens_medido != null) g.dens.push(Number(m.dens_medido));
    if (m.tva_medido != null) g.tva.push(Number(m.tva_medido));
    if (m.dens_padrao != null) g.densPad = Number(m.dens_padrao);
    if (m.tva_padrao != null) g.tvaPad = Number(m.tva_padrao);
  }));
  const grupos = Object.values(porCor).sort((a, b) => (padroes[a.cor]?.seq ?? 99) - (padroes[b.cor]?.seq ?? 99));
  const media = arr => arr.reduce((s, v) => s + v, 0) / arr.length;
  const semZeroNeg = (v, d) => { const s = v.toFixed(d); return Number(s) === 0 ? (0).toFixed(d) : s; };

  let linhas = '';
  grupos.forEach(g => {
    const densAlvo = padroes[g.cor]?.dens ?? g.densPad;
    const tvaAlvo = padroes[g.cor]?.tva ?? g.tvaPad;
    if (g.dens.length) {
      const avg = media(g.dens);
      const desvio = densAlvo != null ? avg - densAlvo : null;
      const ok = desvio == null || Math.abs(desvio) <= tol.dens + 1e-9;
      linhas += `<tr><td><strong>${seqEsc(g.cor)}</strong> (Densidade)</td><td>${seqF(densAlvo, 2)}</td><td>${avg.toFixed(2)}</td>
        <td style="color:${ok ? 'inherit' : 'var(--active-red)'}">${desvio == null ? '-' : semZeroNeg(desvio, 2)}</td>
        <td><span class="laudo-badge ${ok ? 'badge-success' : 'badge-danger'}">${ok ? 'OK' : 'FORA'}</span></td></tr>`;
    }
    if (g.tva.length) {
      const avg = media(g.tva);
      const desvio = tvaAlvo != null ? avg - tvaAlvo : null;
      const ok = desvio == null || Math.abs(desvio) <= tol.tva + 1e-9;
      linhas += `<tr><td><span style="color:var(--text-light)">${seqEsc(g.cor)} (% Ganho de Ponto)</span></td><td>${seqF(tvaAlvo, 0)}%</td><td>${avg.toFixed(1)}%</td>
        <td>${desvio == null ? '-' : semZeroNeg(desvio, 1) + '%'}</td>
        <td><span class="laudo-badge ${ok ? 'badge-success' : 'badge-warning'}">${ok ? 'OK' : 'FORA'}</span></td></tr>`;
    }
  });

  let html = `<div class="laudo-section">
      <h4><i class="fas fa-microscope"></i> Controle de Processo (Sequência de Cores)</h4>
      <div class="table-container" style="overflow-x:auto;"><table class="laudo-table">
        <thead><tr><th>Elemento</th><th>Alvo Padrão</th><th>Média OP</th><th>Desvio</th><th>Status</th></tr></thead>
        <tbody>${linhas || '<tr><td colspan="5">Sem medições de densidade / ganho de ponto.</td></tr>'}</tbody>
      </table></div></div>`;

  const opValores = processData.map(r => parseFloat(r.opacidade_medido)).filter(v => !isNaN(v));
  if (opValores.length) {
    const avgOp = media(opValores);
    const ok = seqIn(avgOp, opac?.min ?? null, opac?.max ?? null);
    html += `<div class="laudo-section">
        <h4><i class="fas fa-fill-drip"></i> Opacidade do Branco</h4>
        <div class="compliance-summary">
          <div class="compliance-item"><span>Objetivo: <strong>${seqF(opac?.obj, 0)}%</strong> (${seqF(opac?.min, 0)}–${seqF(opac?.max, 0)}%)</span></div>
          <div class="compliance-item"><span>Média Produzida: <strong style="font-size:1.2rem; color:var(--primary)">${avgOp.toFixed(1)}%</strong></span></div>
          <div class="compliance-item"><span class="laudo-badge ${ok ? 'badge-success' : 'badge-danger'}">${ok ? 'CONFORME' : 'FORA DO PADRÃO'}</span></div>
        </div></div>`;
  }
  return html;
}
