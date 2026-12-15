import {
  supabase,
  showToast,
  formatDate,
  escapeHtml,
} from './supabase-client.js';
import { getAlunosCache } from './alunos.js';

let currentProfile = null;
let cifrasCache = [];
let cifrasTableAvailable = true;
let activeCifra = null;
let editingId = null;
let previewFontPx = 15;
let transposeOffset = 0;
let searchQuery = '';
let instrumentFilter = 'todos';
const selectedCifraRecipients = new Set();

const LOCAL_CIFRAS_KEY = 'unlimited_musica_cifras_fallback_v5';
const INSTRUMENTOS = [
  'Todos',
  'Canto',
  'Violão',
  'Guitarra',
  'Piano/Teclado',
  'Bateria',
  'Baixo',
  'Outro',
];
const QUICK_CHORDS = ['C', 'Cm', 'D', 'Dm', 'E', 'Em', 'F', 'G', 'A', 'Am', 'B', 'Bm', '7', 'm7', '/'];

const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_TO_SHARP = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };

const CHORD_TOKEN_RE = /^[A-G](#|b)?(m|maj|min|dim|aug|sus|add|M)?[0-9]{0,2}(\/[A-G](#|b)?)?(\([0-9,#b+-]+\))?$/;

export function isChordLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/);
  const chordHits = tokens.filter((t) => CHORD_TOKEN_RE.test(t)).length;
  return chordHits > 0 && chordHits / tokens.length >= 0.6;
}

function isSectionLine(line) {
  const t = line.trim();
  return /^\[.+\]$/.test(t) || /^(Intro|Verso|Estrofe|Refrão|Coro|Ponte|Solo|Final)\b.*:?$/i.test(t);
}

function transposeRoot(note, semitones) {
  const norm = FLAT_TO_SHARP[note] || note;
  const idx = NOTES_SHARP.indexOf(norm);
  if (idx === -1) return note;
  return NOTES_SHARP[(idx + semitones + 120) % 12];
}

function transposeChordToken(token, semitones) {
  if (semitones === 0) return token;
  return token.replace(/([A-G](?:#|b)?)/g, (match) => transposeRoot(match, semitones));
}

function transposeContent(text, semitones) {
  if (!semitones) return text;
  return text
    .split('\n')
    .map((line) => {
      if (!isChordLine(line)) return line;
      return line.replace(/\S+/g, (tok) =>
        CHORD_TOKEN_RE.test(tok) ? transposeChordToken(tok, semitones) : tok
      );
    })
    .join('\n');
}

function prepareLinesForChords(rawText) {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    if (isSectionLine(line) || isChordLine(line)) {
      out.push(line);
      continue;
    }
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (prev === null || (prev.trim() !== '' && !isChordLine(prev))) {
      out.push('');
    }
    out.push(line);
  }
  return out.join('\n');
}

function formatCifraHtmlLines(content, semitones = 0) {
  const transposed = transposeContent(content || '', semitones);
  return transposed
    .split('\n')
    .map((line) => {
      const safe = escapeHtml(line || ' ');
      if (isChordLine(line)) {
        return `<div class="cifra-line--chord">${safe}</div>`;
      }
      if (isSectionLine(line)) {
        return `<div class="cifra-line--section">${safe}</div>`;
      }
      return `<div>${safe}</div>`;
    })
    .join('');
}

function isMissingCifrasTable(error) {
  const msg = String(error?.message || '');
  return error?.code === '42P01' || error?.code === 'PGRST205' || msg.includes('cifras');
}

function readLocalCifras() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_CIFRAS_KEY) || '[]');
  } catch {
    return [];
  }
}

function writeLocalCifras(list) {
  try {
    localStorage.setItem(LOCAL_CIFRAS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function initCifrasModule(profile) {
  currentProfile = profile;
  renderShell();
  loadCifras();

  window.addEventListener('cifras:refresh', loadCifras);
  window.addEventListener('alunos:loaded', () => {
    if (currentProfile?.role === 'professor') {
      renderCifraRecipients();
      renderCifrasList();
    }
  });
}

function renderShell() {
  const root = document.getElementById('tab-cifras');
  if (!root) return;

  const isProf = currentProfile.role === 'professor';

  if (!isProf) {
    root.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 class="text-lg font-bold text-brand">Letras & Cifras</h2>
          <p class="text-sm text-muted">Visualize as cifras com acordes alinhados e imprima em PDF ou papel.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <input id="cifra-busca" type="search" class="form-input" style="width: auto; min-width: 190px;" placeholder="Buscar música ou artista..." />
          <button type="button" id="cifra-refresh-btn" class="btn btn-secondary btn-sm">Atualizar</button>
        </div>
      </div>

      <div id="cifras-notice"></div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div id="cifras-list" class="flex flex-col gap-3"></div>
        <div id="cifra-viewer" class="lg:col-span-2"></div>
      </div>
    `;

    document.getElementById('cifra-busca')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderCifrasList();
    });
    document.getElementById('cifra-refresh-btn')?.addEventListener('click', loadCifras);
    root.addEventListener('click', handleCifrasClick);
    return;
  }

  root.innerHTML = `
    <div id="cifras-notice"></div>
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <!-- Editor de Letras & Cifras -->
      <div class="card">
        <div class="flex items-center justify-between gap-2 mb-1">
          <h2 id="cifra-form-title" class="text-lg font-bold text-brand">Nova Letra / Cifra</h2>
          <button type="button" id="cifra-reset-btn" class="btn btn-secondary btn-sm">Limpar</button>
        </div>
        <p class="text-xs text-muted mb-4">
          Cole a letra, clique em <strong>Preparar linhas p/ cifras</strong> e posicione os acordes exatamente em cima das palavras.
        </p>

        <form id="cifra-form">
          <div class="form-group">
            <label class="form-label" for="cifra-titulo">Nome da música / louvor</label>
            <input id="cifra-titulo" type="text" class="form-input" placeholder="Ex.: Bondade de Deus" required />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="form-group">
              <label class="form-label" for="cifra-artista">Artista / Ministério</label>
              <input id="cifra-artista" type="text" class="form-input" placeholder="Ex.: Isaías Saad" />
            </div>
            <div class="form-group">
              <label class="form-label" for="cifra-tom">Tom original</label>
              <input id="cifra-tom" type="text" class="form-input" value="G" placeholder="Ex.: G, Am, C#" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="form-group">
              <label class="form-label" for="cifra-instrumento">Grupo / Instrumento</label>
              <select id="cifra-instrumento" class="form-select">
                ${INSTRUMENTOS.map((inst) => `<option value="${inst}">${inst}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="cifra-dest-modo">Destinatário</label>
              <select id="cifra-dest-modo" class="form-select">
                <option value="publico">Público (instrumento selecionado)</option>
                <option value="especificos">Alunos específicos (1 ou mais)</option>
              </select>
            </div>
          </div>

          <div id="cifra-dest-box" class="form-group recipient-box hidden">
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-xs font-semibold text-brand">Alunos selecionados:</span>
              <span id="cifra-dest-count" class="text-xs text-muted">0 selecionado(s)</span>
            </div>
            <input id="cifra-dest-busca" type="search" class="form-input" style="padding: 0.4rem 0.65rem; font-size: 0.8125rem;" placeholder="Filtrar aluno..." />
            <div id="cifra-dest-list" class="recipient-list"></div>
          </div>

          <div class="form-group">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label class="form-label" for="cifra-conteudo">Letra e Cifras (fonte monoespaçada)</label>
              <button type="button" id="cifra-space-btn" class="btn btn-secondary btn-sm">
                ↕ Preparar linhas p/ cifras
              </button>
            </div>

            <div class="cifra-toolbar" aria-label="Inserir acorde rápido">
              ${QUICK_CHORDS.map((ch) => `<button type="button" class="chord-chip" data-insert-chord="${ch}">${ch}</button>`).join('')}
            </div>

            <textarea
              id="cifra-conteudo"
              class="form-textarea cifra-textarea"
              placeholder="[Verso 1]&#10;G                 C      G&#10;Te amo, Deus, Tua graça nunca falha..."
              required
            ></textarea>
          </div>

          <div class="form-group">
            <label class="form-label" for="cifra-obs">Anotações para o aluno (opcional)</label>
            <input id="cifra-obs" type="text" class="form-input" placeholder="Ex.: Capotraste na 2ª casa • Batida pop" />
          </div>

          <button type="submit" id="cifra-save-btn" class="btn btn-primary w-full">
            Salvar Cifra
          </button>
        </form>
      </div>

      <!-- Prévia Pronta para Impressão + Biblioteca Salva -->
      <div class="lg:col-span-2 flex flex-col gap-6">
        <div id="cifra-viewer"></div>

        <div>
          <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h3 class="text-base font-bold text-brand">Cifras Salvas</h3>
            <div class="flex flex-wrap gap-2">
              <input id="cifra-busca" type="search" class="form-input" style="width: auto; min-width: 180px;" placeholder="Buscar cifra..." />
              <select id="cifra-filtro-inst" class="form-select" style="width: auto;">
                <option value="todos">Todos instrumentos</option>
                ${INSTRUMENTOS.map((inst) => `<option value="${inst}">${inst}</option>`).join('')}
              </select>
            </div>
          </div>
          <div id="cifras-list" class="grid grid-cols-1 sm:grid-cols-2 gap-3"></div>
        </div>
      </div>
    </div>
  `;

  const modoSelect = document.getElementById('cifra-dest-modo');
  const destBox = document.getElementById('cifra-dest-box');
  const destBusca = document.getElementById('cifra-dest-busca');
  const destList = document.getElementById('cifra-dest-list');

  modoSelect?.addEventListener('change', () => {
    destBox?.classList.toggle('hidden', modoSelect.value !== 'especificos');
    if (modoSelect.value === 'especificos') renderCifraRecipients();
  });

  destBusca?.addEventListener('input', renderCifraRecipients);
  destList?.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-aluno-id]');
    if (!cb) return;
    if (cb.checked) selectedCifraRecipients.add(cb.dataset.alunoId);
    else selectedCifraRecipients.delete(cb.dataset.alunoId);
    updateCifraRecipientCount();
  });

  document.getElementById('cifra-space-btn')?.addEventListener('click', () => {
    const ta = document.getElementById('cifra-conteudo');
    if (!ta) return;
    ta.value = prepareLinesForChords(ta.value);
    syncDraftPreview();
    showToast('Linhas espaçadas! Agora digite as cifras acima de cada palavra.', 'info');
  });

  document.getElementById('cifra-reset-btn')?.addEventListener('click', resetEditorForm);

  // Live preview ao digitar no editor
  ['cifra-titulo', 'cifra-artista', 'cifra-tom', 'cifra-conteudo', 'cifra-obs'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', syncDraftPreview);
  });

  document.getElementById('cifra-form')?.addEventListener('submit', handleSaveCifra);
  document.getElementById('cifra-busca')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderCifrasList();
  });
  document.getElementById('cifra-filtro-inst')?.addEventListener('change', (e) => {
    instrumentFilter = e.target.value;
    renderCifrasList();
  });

  root.addEventListener('click', handleCifrasClick);
  syncDraftPreview();
}

function updateCifraRecipientCount() {
  const el = document.getElementById('cifra-dest-count');
  if (el) el.textContent = `${selectedCifraRecipients.size} selecionado(s)`;
}

function renderCifraRecipients() {
  const listEl = document.getElementById('cifra-dest-list');
  if (!listEl) return;
  const q = (document.getElementById('cifra-dest-busca')?.value || '').trim().toLowerCase();
  const ativos = getAlunosCache().filter((a) => a.ativo !== false);
  const filtered = ativos.filter(
    (a) =>
      !q ||
      (a.nome || '').toLowerCase().includes(q) ||
      (a.instrumento || '').toLowerCase().includes(q)
  );

  if (filtered.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-muted" style="padding: 0.4rem;">Nenhum aluno ativo encontrado.</p>`;
    updateCifraRecipientCount();
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (a) => `
      <label class="recipient-item">
        <span class="flex items-center gap-2">
          <input type="checkbox" data-aluno-id="${a.id}" ${selectedCifraRecipients.has(a.id) ? 'checked' : ''} />
          <span class="font-medium">${escapeHtml(a.nome)}</span>
        </span>
        <span class="badge badge-brand">${escapeHtml(a.instrumento)}</span>
      </label>`
    )
    .join('');
  updateCifraRecipientCount();
}

function syncDraftPreview() {
  if (currentProfile?.role !== 'professor') return;
  activeCifra = {
    id: editingId,
    titulo: document.getElementById('cifra-titulo')?.value.trim() || 'Prévia da Cifra',
    artista: document.getElementById('cifra-artista')?.value.trim() || '',
    tom: document.getElementById('cifra-tom')?.value.trim() || 'C',
    conteudo: document.getElementById('cifra-conteudo')?.value || '',
    observacoes: document.getElementById('cifra-obs')?.value.trim() || '',
  };
  renderCifraViewer();
}

export async function loadCifras() {
  if (!currentProfile) return;

  const { data, error } = await supabase
    .from('cifras')
    .select('*')
    .order('updated_at', { ascending: false });

  if (error) {
    if (isMissingCifrasTable(error)) {
      cifrasTableAvailable = false;
      cifrasCache = readLocalCifras();
    } else {
      showToast('Erro ao carregar cifras.', 'error');
      return;
    }
  } else {
    cifrasTableAvailable = true;
    cifrasCache = data || [];
  }

  renderNotice();
  if (currentProfile.role !== 'professor' && !activeCifra && cifrasCache.length > 0) {
    activeCifra = cifrasCache[0];
  }
  renderCifrasList();
  renderCifraViewer();
}

function renderNotice() {
  const el = document.getElementById('cifras-notice');
  if (!el) return;
  if (cifrasTableAvailable || currentProfile.role !== 'professor') {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = `
    <div class="mb-4 text-xs" style="padding: 0.75rem 1rem; border-radius: var(--radius-lg); background: #fffbeb; color: #92400e; border: 1px solid #fde68a;">
      A tabela <strong>cifras</strong> ainda não foi criada no Supabase. Você já pode editar e imprimir normalmente aqui; para compartilhar com os alunos no aplicativo deles, execute <code>supabase/update-v5.sql</code> no SQL Editor do Supabase.
    </div>`;
}

function renderCifrasList() {
  const container = document.getElementById('cifras-list');
  if (!container) return;

  const isProf = currentProfile.role === 'professor';
  const q = searchQuery.trim().toLowerCase();

  const filtered = cifrasCache.filter((c) => {
    const matchQ =
      !q ||
      (c.titulo || '').toLowerCase().includes(q) ||
      (c.artista || '').toLowerCase().includes(q);
    const matchInst = !isProf || instrumentFilter === 'todos' || c.instrumento === instrumentFilter;
    return matchQ && matchInst;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <p class="font-semibold">Nenhuma cifra encontrada</p>
        <p class="text-sm mt-1">
          ${isProf ? 'Use o formulário ao lado para montar a primeira cifra.' : 'Quando o professor publicar letras e cifras, elas aparecerão aqui.'}
        </p>
      </div>`;
    return;
  }

  container.innerHTML = filtered
    .map((c) => {
      const isSelected = activeCifra?.id === c.id;
      const destCount = Array.isArray(c.destinatarios_ids) ? c.destinatarios_ids.length : 0;
      const destBadge = destCount > 0 ? `${destCount} aluno(s)` : c.instrumento || 'Todos';

      return `
        <article class="card card--hover flex flex-col justify-between gap-2" style="${isSelected ? 'border-color: var(--brand-800); background: var(--brand-50);' : ''}">
          <div>
            <div class="flex items-start justify-between gap-2">
              <h4 class="font-bold text-sm text-brand">${escapeHtml(c.titulo)}</h4>
              <span class="badge badge-brand">Tom ${escapeHtml(c.tom || 'C')}</span>
            </div>
            ${c.artista ? `<p class="text-xs text-muted">${escapeHtml(c.artista)}</p>` : ''}
            <div class="flex flex-wrap gap-1 mt-2">
              <span class="badge badge-pago">${escapeHtml(destBadge)}</span>
            </div>
          </div>

          <div class="flex flex-wrap gap-2 mt-2">
            <button type="button" class="btn btn-primary btn-sm flex-1" data-view-cifra="${c.id}">
              Abrir / Imprimir
            </button>
            ${
              isProf
                ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-cifra="${c.id}">Editar</button>
                   <button type="button" class="btn btn-danger btn-sm" data-delete-cifra="${c.id}">Excluir</button>`
                : ''
            }
          </div>
        </article>`;
    })
    .join('');
}

function renderCifraViewer() {
  const viewer = document.getElementById('cifra-viewer');
  if (!viewer) return;

  if (!activeCifra || (!activeCifra.conteudo && !activeCifra.id)) {
    viewer.innerHTML = `
      <div class="empty-state">
        <p class="font-semibold">Selecione ou digite uma cifra para visualizar</p>
        <p class="text-sm mt-1">A prévia abaixo já sai diagramada e alinhada para impressão em folha A4.</p>
      </div>`;
    return;
  }

  const displayTom = activeCifra.tom
    ? transposeChordToken(activeCifra.tom, transposeOffset)
    : 'C';

  viewer.innerHTML = `
    <div class="cifra-sheet">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3" style="border-bottom: 1px solid var(--slate-200);">
        <div>
          <span class="badge badge-brand mb-1">Folha Pronta para Impressão</span>
          <h3 class="text-xl font-bold text-brand">${escapeHtml(activeCifra.titulo || 'Sem título')}</h3>
          <p class="text-xs text-muted">
            ${activeCifra.artista ? `${escapeHtml(activeCifra.artista)} • ` : ''}
            Tom: <strong>${escapeHtml(displayTom)}</strong>
            ${activeCifra.observacoes ? ` • ${escapeHtml(activeCifra.observacoes)}` : ''}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="btn btn-secondary btn-sm" data-cifra-font="-1" title="Diminuir fonte">A-</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cifra-font="1" title="Aumentar fonte">A+</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cifra-transpose="-1">Tom -1</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cifra-transpose="1">Tom +1</button>
          <button type="button" class="btn btn-primary btn-sm" data-cifra-print>
            🖨️ Imprimir / Salvar PDF
          </button>
        </div>
      </div>

      <div class="cifra-sheet__pre" style="font-size: ${previewFontPx}px;">${formatCifraHtmlLines(
        activeCifra.conteudo || '',
        transposeOffset
      )}</div>
    </div>
  `;
}

function handlePrintCifra() {
  if (!activeCifra) return;
  const printRoot = document.getElementById('cifra-print-root');
  if (!printRoot) return;

  const displayTom = activeCifra.tom
    ? transposeChordToken(activeCifra.tom, transposeOffset)
    : 'C';

  printRoot.innerHTML = `
    <div class="cifra-print-header">
      <div>
        <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.14em; color: #475569;">
          Unlimited Escola de Música
        </div>
        <h1 style="font-size: 22px; font-weight: 800; color: #1d2150; margin: 2px 0 0;">
          ${escapeHtml(activeCifra.titulo || '')}
        </h1>
        ${
          activeCifra.artista
            ? `<div style="font-size: 13px; color: #475569;">${escapeHtml(activeCifra.artista)}</div>`
            : ''
        }
      </div>
      <div style="text-align: right;">
        <div style="font-size: 13px; font-weight: 700; color: #1d2150;">Tom: ${escapeHtml(displayTom)}</div>
        ${
          activeCifra.observacoes
            ? `<div style="font-size: 11px; color: #475569;">${escapeHtml(activeCifra.observacoes)}</div>`
            : ''
        }
      </div>
    </div>
    <div class="cifra-sheet__pre" style="font-size: ${previewFontPx}px;">${formatCifraHtmlLines(
      activeCifra.conteudo || '',
      transposeOffset
    )}</div>
  `;

  window.print();
}

function resetEditorForm() {
  editingId = null;
  transposeOffset = 0;
  selectedCifraRecipients.clear();
  document.getElementById('cifra-form')?.reset();
  document.getElementById('cifra-form-title').textContent = 'Nova Letra / Cifra';
  document.getElementById('cifra-save-btn').textContent = 'Salvar Cifra';
  document.getElementById('cifra-dest-box')?.classList.add('hidden');
  renderCifraRecipients();
  syncDraftPreview();
}

function loadIntoEditor(cifra) {
  editingId = cifra.id;
  transposeOffset = 0;
  document.getElementById('cifra-form-title').textContent = 'Editar Cifra';
  document.getElementById('cifra-save-btn').textContent = 'Salvar Alterações';
  document.getElementById('cifra-titulo').value = cifra.titulo || '';
  document.getElementById('cifra-artista').value = cifra.artista || '';
  document.getElementById('cifra-tom').value = cifra.tom || 'C';
  document.getElementById('cifra-instrumento').value = cifra.instrumento || 'Todos';
  document.getElementById('cifra-conteudo').value = cifra.conteudo || '';
  document.getElementById('cifra-obs').value = cifra.observacoes || '';

  selectedCifraRecipients.clear();
  const ids = Array.isArray(cifra.destinatarios_ids) ? cifra.destinatarios_ids : [];
  ids.forEach((id) => selectedCifraRecipients.add(id));

  const modoEl = document.getElementById('cifra-dest-modo');
  const destBox = document.getElementById('cifra-dest-box');
  if (modoEl) modoEl.value = ids.length > 0 ? 'especificos' : 'publico';
  destBox?.classList.toggle('hidden', ids.length === 0);
  renderCifraRecipients();

  activeCifra = { ...cifra };
  renderCifraViewer();
  document.getElementById('cifra-titulo')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function handleSaveCifra(e) {
  e.preventDefault();
  const titulo = document.getElementById('cifra-titulo')?.value.trim();
  const artista = document.getElementById('cifra-artista')?.value.trim() || null;
  const tom = document.getElementById('cifra-tom')?.value.trim() || 'C';
  const instrumento = document.getElementById('cifra-instrumento')?.value || 'Todos';
  const conteudo = document.getElementById('cifra-conteudo')?.value || '';
  const observacoes = document.getElementById('cifra-obs')?.value.trim() || null;
  const modo = document.getElementById('cifra-dest-modo')?.value || 'publico';
  const recipientIds = modo === 'especificos' ? [...selectedCifraRecipients] : [];

  if (!titulo || !conteudo.trim()) {
    showToast('Informe o título e a letra/cifra.', 'error');
    return;
  }

  if (modo === 'especificos' && recipientIds.length === 0) {
    showToast('Selecione pelo menos 1 aluno ou mude para Público.', 'error');
    return;
  }

  const saveBtn = document.getElementById('cifra-save-btn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Salvando...';

  const payload = {
    titulo,
    artista,
    tom,
    instrumento,
    conteudo,
    observacoes,
    destinatarios_ids: recipientIds.length > 0 ? recipientIds : null,
    created_by: currentProfile.id,
  };

  if (cifrasTableAvailable) {
    let error = null;
    if (editingId && !String(editingId).startsWith('local-')) {
      ({ error } = await supabase.from('cifras').update(payload).eq('id', editingId));
    } else {
      ({ error } = await supabase.from('cifras').insert(payload));
    }

    if (error) {
      if (isMissingCifrasTable(error)) {
        cifrasTableAvailable = false;
      } else {
        showToast(error.message || 'Erro ao salvar cifra.', 'error');
        saveBtn.disabled = false;
        saveBtn.textContent = editingId ? 'Salvar Alterações' : 'Salvar Cifra';
        return;
      }
    }
  }

  if (!cifrasTableAvailable) {
    const local = readLocalCifras();
    const now = new Date().toISOString();
    if (editingId) {
      const idx = local.findIndex((item) => item.id === editingId);
      if (idx >= 0) local[idx] = { ...local[idx], ...payload, updated_at: now };
    } else {
      local.unshift({ id: `local-${Date.now()}`, ...payload, created_at: now, updated_at: now });
    }
    writeLocalCifras(local);
  }

  showToast(editingId ? 'Cifra atualizada!' : 'Cifra salva com sucesso!', 'success');
  saveBtn.disabled = false;
  resetEditorForm();
  await loadCifras();
}

async function handleCifrasClick(e) {
  const chordBtn = e.target.closest('[data-insert-chord]');
  if (chordBtn) {
    const ta = document.getElementById('cifra-conteudo');
    if (!ta) return;
    const chord = chordBtn.dataset.insertChord;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const insertText = chord === '7' || chord === 'm7' || chord === '/' ? chord : `${chord} `;
    ta.value = ta.value.slice(0, start) + insertText + ta.value.slice(end);
    ta.focus();
    ta.setSelectionRange(start + insertText.length, start + insertText.length);
    syncDraftPreview();
    return;
  }

  const fontBtn = e.target.closest('[data-cifra-font]');
  if (fontBtn) {
    previewFontPx = Math.max(11, Math.min(24, previewFontPx + Number(fontBtn.dataset.cifraFont)));
    renderCifraViewer();
    return;
  }

  const transBtn = e.target.closest('[data-cifra-transpose]');
  if (transBtn) {
    transposeOffset += Number(transBtn.dataset.cifraTranspose);
    renderCifraViewer();
    return;
  }

  if (e.target.closest('[data-cifra-print]')) {
    handlePrintCifra();
    return;
  }

  const viewBtn = e.target.closest('[data-view-cifra]');
  if (viewBtn) {
    const found = cifrasCache.find((c) => c.id === viewBtn.dataset.viewCifra);
    if (found) {
      activeCifra = { ...found };
      transposeOffset = 0;
      renderCifrasList();
      renderCifraViewer();
      document.getElementById('cifra-viewer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return;
  }

  const editBtn = e.target.closest('[data-edit-cifra]');
  if (editBtn) {
    const found = cifrasCache.find((c) => c.id === editBtn.dataset.editCifra);
    if (found) loadIntoEditor(found);
    return;
  }

  const delBtn = e.target.closest('[data-delete-cifra]');
  if (delBtn) {
    if (!window.confirm('Excluir esta cifra?')) return;
    const id = delBtn.dataset.deleteCifra;
    if (cifrasTableAvailable && !String(id).startsWith('local-')) {
      const { error } = await supabase.from('cifras').delete().eq('id', id);
      if (error) {
        showToast('Erro ao excluir cifra.', 'error');
        return;
      }
    } else {
      writeLocalCifras(readLocalCifras().filter((c) => c.id !== id));
    }
    if (activeCifra?.id === id) activeCifra = null;
    showToast('Cifra removida.', 'info');
    await loadCifras();
  }
}
