import {
  supabase,
  showToast,
  formatDate,
  escapeHtml,
  isValidHttpUrl,
  openModal,
  closeModal,
} from './supabase-client.js';
import { getAlunosCache } from './alunos.js';

let currentProfile = null;
let materiaisCache = [];
let progressoCache = [];
let progressoTableAvailable = true;
let alunoTipoFiltro = 'todos';
let profBuscaQuery = '';
let profInstrumentoFiltro = 'todos';
const selectedCreateRecipients = new Set();

const INSTRUMENTOS = [
  'Canto',
  'Violão',
  'Guitarra',
  'Piano/Teclado',
  'Bateria',
  'Baixo',
  'Outro',
  'Todos',
];

const TIPO_LABELS = {
  video: '🎬 Vídeo',
  pdf: '📄 PDF / Cifra',
  audio: '🎵 Áudio',
  outro: '📁 Arquivo',
};

const LOCAL_PROGRESS_KEY = 'unlimited_musica_progresso_fallback_v5';

export function initMateriaisModule(profile) {
  currentProfile = profile;
  loadMateriais();
  window.addEventListener('materiais:refresh', loadMateriais);

  if (profile.role === 'professor') {
    const origemSelect = document.getElementById('material-origem');
    const driveGroup = document.getElementById('material-drive-group');
    const storageGroup = document.getElementById('material-storage-group');

    origemSelect?.addEventListener('change', () => {
      const isDrive = origemSelect.value === 'drive';
      driveGroup?.classList.toggle('hidden', !isDrive);
      storageGroup?.classList.toggle('hidden', isDrive);
    });

    const modoSelect = document.getElementById('material-destinatario-modo');
    const destBox = document.getElementById('material-destinatarios-box');
    const destBusca = document.getElementById('material-destinatarios-busca');
    const destList = document.getElementById('material-destinatarios-list');

    modoSelect?.addEventListener('change', () => {
      const isSpecific = modoSelect.value === 'especificos';
      destBox?.classList.toggle('hidden', !isSpecific);
      if (isSpecific) renderCreateRecipientCheckboxes(destBusca?.value || '');
    });

    destBusca?.addEventListener('input', (e) => {
      renderCreateRecipientCheckboxes(e.target.value);
    });

    destList?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[type="checkbox"][data-aluno-id]');
      if (!cb) return;
      if (cb.checked) selectedCreateRecipients.add(cb.dataset.alunoId);
      else selectedCreateRecipients.delete(cb.dataset.alunoId);
      updateCreateRecipientsCount();
    });

    window.addEventListener('alunos:loaded', () => {
      renderCreateRecipientCheckboxes(destBusca?.value || '');
      renderMateriaisList();
    });

    document
      .getElementById('material-upload-form')
      ?.addEventListener('submit', handleMaterialSubmit);

    document
      .getElementById('prof-materiais-list')
      ?.addEventListener('click', handleProfessorMaterialAction);

    document
      .getElementById('busca-materiais-input')
      ?.addEventListener('input', (e) => {
        profBuscaQuery = e.target.value;
        renderMateriaisList();
      });

    document
      .getElementById('prof-materiais-instrumento')
      ?.addEventListener('change', (e) => {
        profInstrumentoFiltro = e.target.value;
        renderMateriaisList();
      });
  } else {
    document
      .getElementById('aluno-refresh-materiais')
      ?.addEventListener('click', loadMateriais);

    document
      .getElementById('aluno-materiais-filtros')
      ?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-tipo]');
        if (!chip) return;
        alunoTipoFiltro = chip.dataset.tipo;
        document
          .querySelectorAll('#aluno-materiais-filtros .chip')
          .forEach((c) => c.classList.toggle('is-active', c === chip));
        renderMateriaisList();
      });

    document
      .getElementById('aluno-materiais-list')
      ?.addEventListener('click', handleAlunoMaterialAction);
  }
}

function updateCreateRecipientsCount() {
  const countEl = document.getElementById('material-destinatarios-count');
  if (countEl) {
    countEl.textContent = `${selectedCreateRecipients.size} selecionado(s)`;
  }
}

function renderRecipientListHtml(alunos, selectedSet, query = '') {
  const q = query.trim().toLowerCase();
  const ativos = (alunos || []).filter((a) => a.ativo !== false);
  const filtered = ativos.filter(
    (a) =>
      !q ||
      (a.nome || '').toLowerCase().includes(q) ||
      (a.instrumento || '').toLowerCase().includes(q)
  );

  if (filtered.length === 0) {
    return `<p class="text-xs text-muted" style="padding: 0.5rem;">Nenhum aluno ativo encontrado.</p>`;
  }

  return filtered
    .map(
      (a) => `
      <label class="recipient-item">
        <span class="flex items-center gap-2">
          <input type="checkbox" data-aluno-id="${a.id}" ${selectedSet.has(a.id) ? 'checked' : ''} />
          <span class="font-medium">${escapeHtml(a.nome)}</span>
        </span>
        <span class="badge badge-brand">${escapeHtml(a.instrumento)}</span>
      </label>`
    )
    .join('');
}

function renderCreateRecipientCheckboxes(query = '') {
  const container = document.getElementById('material-destinatarios-list');
  if (!container) return;
  container.innerHTML = renderRecipientListHtml(getAlunosCache(), selectedCreateRecipients, query);
  updateCreateRecipientsCount();
}

/**
 * Extrai ID e URL de embed para Google Drive e YouTube
 */
function parseExternalMediaUrl(rawUrl) {
  if (!isValidHttpUrl(rawUrl)) return null;
  const url = rawUrl.trim();

  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    const id = ytMatch[1];
    return {
      provider: 'youtube',
      isFolder: false,
      id,
      viewUrl: `https://www.youtube.com/watch?v=${id}`,
      previewUrl: `https://www.youtube.com/embed/${id}?rel=0`,
    };
  }

  const folderMatch = url.match(/\/drive\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch) {
    return {
      provider: 'drive',
      isFolder: true,
      id: folderMatch[1],
      viewUrl: url,
      previewUrl: null,
    };
  }

  const fileMatch =
    url.match(/\/(?:file|document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/) ||
    url.match(/[?&]id=([a-zA-Z0-9_-]+)/);

  if (fileMatch) {
    const id = fileMatch[1];
    return {
      provider: 'drive',
      isFolder: false,
      id,
      viewUrl: `https://drive.google.com/file/d/${id}/view`,
      previewUrl: `https://drive.google.com/file/d/${id}/preview`,
    };
  }

  return {
    provider: 'link',
    isFolder: false,
    id: null,
    viewUrl: url,
    previewUrl: null,
  };
}

function readLocalProgresso() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_PROGRESS_KEY) || '[]');
  } catch {
    return [];
  }
}

function writeLocalProgresso(items) {
  try {
    localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

function isMissingTableError(error) {
  const msg = String(error?.message || '');
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    msg.includes('materiais_progresso')
  );
}

async function loadProgresso() {
  if (!currentProfile) return;

  let query = supabase.from('materiais_progresso').select('*');
  if (currentProfile.role !== 'professor') {
    query = query.eq('aluno_id', currentProfile.id);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingTableError(error)) {
      progressoTableAvailable = false;
      const local = readLocalProgresso();
      progressoCache =
        currentProfile.role === 'professor'
          ? local
          : local.filter((p) => p.aluno_id === currentProfile.id);
      return;
    }
    progressoCache = [];
    return;
  }

  progressoTableAvailable = true;
  progressoCache = data || [];
}

export async function loadMateriais() {
  if (!currentProfile) return;

  const selectQuery =
    currentProfile.role === 'professor' ? '*, profiles:aluno_id (nome)' : '*';

  const [{ data, error }] = await Promise.all([
    supabase.from('materiais').select(selectQuery).order('created_at', { ascending: false }),
    loadProgresso(),
  ]);

  if (error) {
    console.error('Erro ao carregar materiais:', error);
    showToast('Erro ao carregar acervo de materiais.', 'error');
    return;
  }

  const rawList = data || [];
  const storagePaths = rawList
    .filter((m) => m.origem === 'storage' && m.video_path)
    .map((m) => m.video_path);

  const signedMap = new Map();
  if (storagePaths.length > 0) {
    const { data: signedList } = await supabase.storage
      .from('aulas-videos')
      .createSignedUrls(storagePaths, 3600);

    (signedList || []).forEach((item) => {
      if (item.path && item.signedUrl) {
        signedMap.set(item.path, item.signedUrl);
      }
    });
  }

  materiaisCache = rawList.map((m) => ({
    ...m,
    signedUrl: m.origem === 'storage' && m.video_path ? signedMap.get(m.video_path) || '' : '',
  }));

  renderMateriaisList();
}

function getDestinatarioLabel(m) {
  const ids = Array.isArray(m.destinatarios_ids) ? m.destinatarios_ids.filter(Boolean) : [];
  const alunosMap = new Map(getAlunosCache().map((a) => [a.id, a.nome]));

  if (ids.length > 1) {
    const nomes = ids.map((id) => alunosMap.get(id) || 'Aluno').slice(0, 3);
    const extra = ids.length > 3 ? ` +${ids.length - 3}` : '';
    return {
      isExclusivo: true,
      label: `Selecionados (${ids.length}): ${nomes.join(', ')}${extra}`,
    };
  }

  const singleId = ids[0] || m.aluno_id;
  if (singleId) {
    const nome = m.profiles?.nome || alunosMap.get(singleId) || 'Aluno';
    return {
      isExclusivo: true,
      label: `Exclusivo: ${nome}`,
    };
  }

  return {
    isExclusivo: false,
    label: `Público • ${m.instrumento}`,
  };
}

function renderAlunoProgressSummary() {
  const box = document.getElementById('aluno-progresso-resumo');
  if (!box) return;

  const total = materiaisCache.length;
  if (total === 0) {
    box.innerHTML = '';
    return;
  }

  const doneIds = new Set(
    progressoCache.filter((p) => p.concluido).map((p) => p.material_id)
  );
  const doneCount = materiaisCache.filter((m) => doneIds.has(m.id)).length;
  const pct = Math.round((doneCount / total) * 100);
  const evaluated = progressoCache.filter((p) => p.professor_estrelas).length;

  box.innerHTML = `
    <div class="card" style="padding: 0.9rem 1.1rem;">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div class="text-sm font-bold text-brand">
          ⭐ Seu Progresso: ${doneCount} de ${total} exercícios concluídos (${pct}%)
        </div>
        ${
          evaluated > 0
            ? `<span class="badge badge-pago">🏅 ${evaluated} avaliado(s) pelo professor</span>`
            : `<span class="text-xs text-muted">Clique na estrela abaixo dos exercícios ao concluir!</span>`
        }
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width: ${pct}%;"></div>
      </div>
    </div>`;
}

function renderStarsString(count) {
  const n = Number(count || 0);
  return '★'.repeat(n) + '☆'.repeat(Math.max(0, 5 - n));
}

function renderMateriaisList() {
  const isProf = currentProfile.role === 'professor';
  const targetId = isProf ? 'prof-materiais-list' : 'aluno-materiais-list';
  const container = document.getElementById(targetId);
  if (!container) return;

  if (!isProf) {
    renderAlunoProgressSummary();
  }

  let list = materiaisCache;

  if (isProf) {
    const q = profBuscaQuery.trim().toLowerCase();
    list = list.filter((m) => {
      const matchQuery =
        !q ||
        m.titulo.toLowerCase().includes(q) ||
        (m.descricao || '').toLowerCase().includes(q);
      const matchInst =
        profInstrumentoFiltro === 'todos' || m.instrumento === profInstrumentoFiltro;
      return matchQuery && matchInst;
    });
  } else if (alunoTipoFiltro !== 'todos') {
    list = list.filter((m) => m.tipo_arquivo === alunoTipoFiltro);
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <p class="font-semibold">Nenhum material encontrado</p>
        <p class="text-sm mt-1">Os vídeos, PDFs e áudios publicados pelo professor aparecerão aqui.</p>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map((m) => {
      const dest = getDestinatarioLabel(m);
      const tipoLabel = TIPO_LABELS[m.tipo_arquivo] || '📁 Arquivo';

      let mediaBlock = '';
      if (m.origem === 'drive' || m.drive_url) {
        const parsed = parseExternalMediaUrl(m.drive_url);
        if (parsed?.previewUrl) {
          const btnLabel =
            parsed.provider === 'youtube' ? 'Abrir no YouTube ↗' : 'Abrir no Google Drive ↗';
          mediaBlock = `
            <div class="video-frame mb-2">
              <iframe
                src="${parsed.previewUrl}"
                title="${escapeHtml(m.titulo)}"
                style="width: 100%; height: 100%; border: 0;"
                allow="autoplay; encrypted-media; picture-in-picture"
                allowfullscreen
                loading="lazy"
              ></iframe>
            </div>
            <a href="${escapeHtml(parsed.viewUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm w-full mb-3">
              ${btnLabel}
            </a>`;
        } else if (parsed?.viewUrl) {
          mediaBlock = `
            <div class="upload-box mb-3" style="padding: 1.5rem 1rem;">
              <p class="text-sm font-semibold text-brand mb-2">${tipoLabel}</p>
              <a href="${escapeHtml(parsed.viewUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
                Abrir Material ↗
              </a>
            </div>`;
        }
      } else {
        mediaBlock = `
          <div class="video-frame mb-3">
            ${
              m.signedUrl
                ? `<video controls playsinline preload="metadata" src="${m.signedUrl}"></video>`
                : `<div class="flex items-center justify-center h-full text-sm text-white">Vídeo indisponível</div>`
            }
          </div>`;
      }

      let incentiveBlock = '';
      if (isProf) {
        const matProg = progressoCache.filter((p) => p.material_id === m.id);
        const doneCount = matProg.filter((p) => p.concluido).length;
        const evalCount = matProg.filter((p) => p.professor_estrelas).length;

        incentiveBlock = `
          <div class="incentive-bar">
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="font-semibold text-brand">⭐ ${doneCount} concluído(s)</span>
              <span class="text-muted">${evalCount} avaliado(s)</span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm w-full" data-avaliar-material="${m.id}">
              🏅 Avaliar / Ver Progresso
            </button>
          </div>`;
      } else {
        const myProg = progressoCache.find(
          (p) => p.material_id === m.id && p.aluno_id === currentProfile.id
        );
        const isDone = Boolean(myProg?.concluido);
        const profStars = Number(myProg?.professor_estrelas || 0);
        const profFeedback = myProg?.professor_feedback || '';

        incentiveBlock = `
          <div class="incentive-bar ${isDone ? 'is-done' : ''}">
            <button
              type="button"
              class="btn btn-star btn-sm w-full ${isDone ? 'is-done' : ''}"
              data-toggle-concluido="${m.id}"
            >
              ${isDone ? '⭐ Exercício Concluído! (Clique para desmarcar)' : '☆ Consegui fazer! Marcar Estrela'}
            </button>
            ${
              profStars > 0
                ? `<div class="text-xs" style="color: var(--brand-800);">
                    <strong>Avaliação do Prof.:</strong>
                    <span style="color: #d97706; letter-spacing: 0.08em;">${renderStarsString(profStars)}</span>
                    (${profStars}/5)
                    ${profFeedback ? `<div class="text-muted mt-1">“${escapeHtml(profFeedback)}”</div>` : ''}
                  </div>`
                : profFeedback
                  ? `<div class="text-xs text-muted"><strong>Feedback do Prof.:</strong> “${escapeHtml(profFeedback)}”</div>`
                  : ''
            }
          </div>`;
      }

      return `
        <article class="card flex flex-col justify-between gap-3">
          <div>
            ${mediaBlock}

            <div class="flex flex-wrap items-center gap-2 mb-2">
              <span class="badge badge-brand">${tipoLabel}</span>
              <span class="badge ${dest.isExclusivo ? 'badge-em_analise' : 'badge-pago'}">
                ${escapeHtml(dest.label)}
              </span>
            </div>

            <h3 class="font-bold text-base text-brand">${escapeHtml(m.titulo)}</h3>

            ${
              m.descricao
                ? `<p class="text-sm text-muted mt-1">${escapeHtml(m.descricao)}</p>`
                : ''
            }

            ${incentiveBlock}
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted pt-2" style="border-top: 1px solid var(--slate-100);">
            <span>Publicado em ${formatDate(m.created_at)}</span>
            ${
              isProf
                ? `<div class="flex gap-2">
                    <button type="button" class="btn btn-secondary btn-sm" data-edit-material="${m.id}">
                      Editar
                    </button>
                    <button type="button" class="btn btn-danger btn-sm" data-delete-material="${m.id}" data-origem="${escapeHtml(m.origem || 'drive')}" data-video-path="${escapeHtml(m.video_path || '')}">
                      Excluir
                    </button>
                  </div>`
                : ''
            }
          </div>
        </article>`;
    })
    .join('');
}

async function handleAlunoMaterialAction(e) {
  const toggleBtn = e.target.closest('[data-toggle-concluido]');
  if (!toggleBtn) return;

  const materialId = toggleBtn.dataset.toggleConcluido;
  const existing = progressoCache.find(
    (p) => p.material_id === materialId && p.aluno_id === currentProfile.id
  );
  const nextConcluido = !existing?.concluido;
  const concluidoAt = nextConcluido ? new Date().toISOString() : null;

  toggleBtn.disabled = true;

  if (progressoTableAvailable) {
    let error = null;
    if (existing?.id) {
      ({ error } = await supabase
        .from('materiais_progresso')
        .update({ concluido: nextConcluido, concluido_at: concluidoAt })
        .eq('id', existing.id));
    } else {
      ({ error } = await supabase.from('materiais_progresso').insert({
        material_id: materialId,
        aluno_id: currentProfile.id,
        concluido: nextConcluido,
        concluido_at: concluidoAt,
      }));
    }

    if (error) {
      if (isMissingTableError(error)) {
        progressoTableAvailable = false;
      } else {
        showToast(error.message || 'Erro ao atualizar progresso.', 'error');
        toggleBtn.disabled = false;
        return;
      }
    }
  }

  if (!progressoTableAvailable) {
    const local = readLocalProgresso();
    const idx = local.findIndex(
      (p) => p.material_id === materialId && p.aluno_id === currentProfile.id
    );
    if (idx >= 0) {
      local[idx] = { ...local[idx], concluido: nextConcluido, concluido_at: concluidoAt };
    } else {
      local.push({
        id: `local-${Date.now()}`,
        material_id: materialId,
        aluno_id: currentProfile.id,
        concluido: nextConcluido,
        concluido_at: concluidoAt,
      });
    }
    writeLocalProgresso(local);
  }

  showToast(
    nextConcluido ? '⭐ Parabéns! Exercício marcado como concluído!' : 'Estrela removida.',
    nextConcluido ? 'success' : 'info'
  );
  await loadProgresso();
  renderMateriaisList();
}

async function handleMaterialSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const titulo = document.getElementById('material-titulo').value.trim();
  const descricao = document.getElementById('material-descricao').value.trim();
  const instrumento = document.getElementById('material-instrumento').value;
  const tipoArquivo = document.getElementById('material-tipo').value;
  const modo = document.getElementById('material-destinatario-modo')?.value || 'publico';
  const origem = document.getElementById('material-origem').value;
  const driveUrl = document.getElementById('material-drive-url').value.trim();
  const fileInput = document.getElementById('material-video');
  const file = fileInput.files?.[0];
  const submitBtn = document.getElementById('material-submit-btn');

  if (!titulo) {
    showToast('Informe o título do material.', 'error');
    return;
  }

  const recipientIds = modo === 'especificos' ? [...selectedCreateRecipients] : [];
  if (modo === 'especificos' && recipientIds.length === 0) {
    showToast('Selecione pelo menos 1 aluno ou mude para Público.', 'error');
    return;
  }

  if (origem === 'drive') {
    if (!driveUrl || !isValidHttpUrl(driveUrl)) {
      showToast('Informe um link válido (https://...) do Google Drive ou YouTube.', 'error');
      return;
    }
  }

  if (origem === 'storage' && !file) {
    showToast('Selecione ou grave um vídeo para enviar.', 'error');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = origem === 'drive' ? 'Salvando link...' : 'Enviando vídeo...';

  try {
    let videoPath = null;

    if (origem === 'storage' && file) {
      const ext = file.name.split('.').pop() || 'mp4';
      videoPath = `${instrumento.toLowerCase().replace(/[^a-z0-9]/g, '-')}/${Date.now()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from('aulas-videos')
        .upload(videoPath, file, {
          contentType: file.type || 'video/mp4',
          upsert: false,
        });

      if (uploadError) throw uploadError;
    }

    const payload = {
      titulo,
      descricao: descricao || null,
      instrumento,
      origem,
      tipo_arquivo: tipoArquivo,
      drive_url: origem === 'drive' ? driveUrl : null,
      video_path: videoPath,
      aluno_id: recipientIds.length === 1 ? recipientIds[0] : null,
      destinatarios_ids: recipientIds.length > 0 ? recipientIds : null,
      created_by: currentProfile.id,
    };

    let { error: insertError } = await supabase.from('materiais').insert(payload);

    if (insertError && String(insertError.message || '').includes('destinatarios_ids')) {
      if (recipientIds.length > 1) {
        throw new Error(
          'Execute o script supabase/update-v5.sql no Supabase para enviar para múltiplos alunos específicos.'
        );
      }
      const { destinatarios_ids: _ignored, ...legacyPayload } = payload;
      ({ error: insertError } = await supabase.from('materiais').insert(legacyPayload));
    }

    if (insertError) throw insertError;

    showToast('Material publicado no acervo!', 'success');
    form.reset();
    selectedCreateRecipients.clear();
    document.getElementById('material-destinatarios-box')?.classList.add('hidden');
    document.getElementById('material-drive-group')?.classList.remove('hidden');
    document.getElementById('material-storage-group')?.classList.add('hidden');
    await loadMateriais();
  } catch (err) {
    showToast(err.message || 'Erro ao publicar material.', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Publicar no Acervo';
  }
}

async function handleProfessorMaterialAction(e) {
  const editBtn = e.target.closest('[data-edit-material]');
  if (editBtn) {
    const item = materiaisCache.find((m) => m.id === editBtn.dataset.editMaterial);
    if (item) openEditMaterialModal(item);
    return;
  }

  const evalBtn = e.target.closest('[data-avaliar-material]');
  if (evalBtn) {
    const item = materiaisCache.find((m) => m.id === evalBtn.dataset.avaliarMaterial);
    if (item) openAvaliarMaterialModal(item);
    return;
  }

  const delBtn = e.target.closest('[data-delete-material]');
  if (delBtn) {
    await handleDeleteMaterial(delBtn);
  }
}

function openEditMaterialModal(material) {
  const initialIds = Array.isArray(material.destinatarios_ids) && material.destinatarios_ids.length > 0
    ? material.destinatarios_ids
    : material.aluno_id
      ? [material.aluno_id]
      : [];
  const editRecipients = new Set(initialIds);
  const initialModo = initialIds.length > 0 ? 'especificos' : 'publico';
  const alunos = getAlunosCache();

  const form = document.createElement('form');
  form.innerHTML = `
    <div class="form-group">
      <label class="form-label" for="edit-mat-titulo">Título da aula / arquivo</label>
      <input id="edit-mat-titulo" type="text" class="form-input" value="${escapeHtml(material.titulo)}" required />
    </div>

    <div class="form-group">
      <label class="form-label" for="edit-mat-desc">Descrição / Orientações</label>
      <textarea id="edit-mat-desc" class="form-textarea">${escapeHtml(material.descricao || '')}</textarea>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="form-group">
        <label class="form-label" for="edit-mat-inst">Instrumento</label>
        <select id="edit-mat-inst" class="form-select">
          ${INSTRUMENTOS.map(
            (inst) => `<option value="${inst}" ${material.instrumento === inst ? 'selected' : ''}>${inst}</option>`
          ).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="edit-mat-tipo">Tipo de arquivo</label>
        <select id="edit-mat-tipo" class="form-select">
          <option value="video" ${material.tipo_arquivo === 'video' ? 'selected' : ''}>Vídeo</option>
          <option value="pdf" ${material.tipo_arquivo === 'pdf' ? 'selected' : ''}>PDF / Partitura / Cifra</option>
          <option value="audio" ${material.tipo_arquivo === 'audio' ? 'selected' : ''}>Áudio / Playback</option>
          <option value="outro" ${material.tipo_arquivo === 'outro' ? 'selected' : ''}>Pasta / Outro arquivo</option>
        </select>
      </div>
    </div>

    <div class="form-group">
      <label class="form-label" for="edit-mat-modo">Destinatário</label>
      <select id="edit-mat-modo" class="form-select">
        <option value="publico" ${initialModo === 'publico' ? 'selected' : ''}>Público (todos desse instrumento)</option>
        <option value="especificos" ${initialModo === 'especificos' ? 'selected' : ''}>Alunos específicos (1 ou mais)</option>
      </select>
    </div>

    <div id="edit-mat-dest-box" class="form-group recipient-box ${initialModo === 'publico' ? 'hidden' : ''}">
      <div class="flex items-center justify-between gap-2 mb-2">
        <span class="text-xs font-semibold text-brand">Selecionados:</span>
        <span id="edit-mat-dest-count" class="text-xs text-muted">${editRecipients.size} selecionado(s)</span>
      </div>
      <input
        id="edit-mat-dest-busca"
        type="search"
        class="form-input"
        style="padding: 0.45rem 0.7rem; font-size: 0.8125rem;"
        placeholder="Filtrar aluno..."
      />
      <div id="edit-mat-dest-list" class="recipient-list"></div>
    </div>

    <div class="form-group">
      <label class="form-label" for="edit-mat-origem">Origem do material</label>
      <select id="edit-mat-origem" class="form-select">
        <option value="drive" ${material.origem !== 'storage' ? 'selected' : ''}>Google Drive ou YouTube</option>
        <option value="storage" ${material.origem === 'storage' ? 'selected' : ''}>Vídeo enviado no Storage</option>
      </select>
    </div>

    <div id="edit-mat-drive-group" class="form-group ${material.origem === 'storage' ? 'hidden' : ''}">
      <label class="form-label" for="edit-mat-url">Link do Google Drive ou YouTube</label>
      <input id="edit-mat-url" type="url" class="form-input" value="${escapeHtml(material.drive_url || '')}" />
    </div>

    <div id="edit-mat-storage-group" class="form-group ${material.origem !== 'storage' ? 'hidden' : ''}">
      <label class="form-label" for="edit-mat-video">Substituir vídeo (opcional)</label>
      <div class="upload-box">
        <input id="edit-mat-video" type="file" accept="video/*" class="w-full text-sm" />
      </div>
      ${material.video_path ? '<p class="text-xs text-muted mt-1">Deixe vazio para manter o vídeo atual.</p>' : ''}
    </div>

    <div class="flex gap-2 mt-4">
      <button type="button" id="edit-mat-cancel" class="btn btn-secondary flex-1">Cancelar</button>
      <button type="submit" class="btn btn-primary flex-1">Salvar Alterações</button>
    </div>
  `;

  const modoEl = form.querySelector('#edit-mat-modo');
  const destBox = form.querySelector('#edit-mat-dest-box');
  const destBusca = form.querySelector('#edit-mat-dest-busca');
  const destList = form.querySelector('#edit-mat-dest-list');
  const destCount = form.querySelector('#edit-mat-dest-count');
  const origemEl = form.querySelector('#edit-mat-origem');
  const driveGroup = form.querySelector('#edit-mat-drive-group');
  const storageGroup = form.querySelector('#edit-mat-storage-group');

  const refreshEditRecipients = () => {
    destList.innerHTML = renderRecipientListHtml(alunos, editRecipients, destBusca.value);
    destCount.textContent = `${editRecipients.size} selecionado(s)`;
  };
  refreshEditRecipients();

  modoEl.addEventListener('change', () => {
    destBox.classList.toggle('hidden', modoEl.value !== 'especificos');
  });
  destBusca.addEventListener('input', refreshEditRecipients);
  destList.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-aluno-id]');
    if (!cb) return;
    if (cb.checked) editRecipients.add(cb.dataset.alunoId);
    else editRecipients.delete(cb.dataset.alunoId);
    destCount.textContent = `${editRecipients.size} selecionado(s)`;
  });

  origemEl.addEventListener('change', () => {
    const isDrive = origemEl.value === 'drive';
    driveGroup.classList.toggle('hidden', !isDrive);
    storageGroup.classList.toggle('hidden', isDrive);
  });

  form.querySelector('#edit-mat-cancel')?.addEventListener('click', closeModal);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const titulo = form.querySelector('#edit-mat-titulo').value.trim();
    const descricao = form.querySelector('#edit-mat-desc').value.trim();
    const instrumento = form.querySelector('#edit-mat-inst').value;
    const tipoArquivo = form.querySelector('#edit-mat-tipo').value;
    const modo = modoEl.value;
    const origem = origemEl.value;
    const driveUrl = form.querySelector('#edit-mat-url').value.trim();
    const newFile = form.querySelector('#edit-mat-video').files?.[0];

    if (!titulo) {
      showToast('Informe o título do material.', 'error');
      return;
    }

    const recipientIds = modo === 'especificos' ? [...editRecipients] : [];
    if (modo === 'especificos' && recipientIds.length === 0) {
      showToast('Selecione pelo menos 1 aluno ou mude para Público.', 'error');
      return;
    }

    if (origem === 'drive' && (!driveUrl || !isValidHttpUrl(driveUrl))) {
      showToast('Informe um link válido (https://...).', 'error');
      return;
    }

    if (origem === 'storage' && !material.video_path && !newFile) {
      showToast('Selecione um vídeo para enviar.', 'error');
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Salvando...';

    try {
      let videoPath = origem === 'storage' ? material.video_path : null;

      if (origem === 'storage' && newFile) {
        const ext = newFile.name.split('.').pop() || 'mp4';
        const nextPath = `${instrumento.toLowerCase().replace(/[^a-z0-9]/g, '-')}/${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from('aulas-videos')
          .upload(nextPath, newFile, { contentType: newFile.type || 'video/mp4', upsert: false });
        if (upErr) throw upErr;
        videoPath = nextPath;
      }

      const updatePayload = {
        titulo,
        descricao: descricao || null,
        instrumento,
        tipo_arquivo: tipoArquivo,
        origem,
        drive_url: origem === 'drive' ? driveUrl : null,
        video_path: videoPath,
        aluno_id: recipientIds.length === 1 ? recipientIds[0] : null,
        destinatarios_ids: recipientIds.length > 0 ? recipientIds : null,
      };

      let { error } = await supabase.from('materiais').update(updatePayload).eq('id', material.id);

      if (error && String(error.message || '').includes('destinatarios_ids')) {
        if (recipientIds.length > 1) {
          throw new Error(
            'Execute o script supabase/update-v5.sql no Supabase para salvar múltiplos destinatários.'
          );
        }
        const { destinatarios_ids: _ignored, ...legacyPayload } = updatePayload;
        ({ error } = await supabase.from('materiais').update(legacyPayload).eq('id', material.id));
      }

      if (error) throw error;

      if (material.video_path && material.video_path !== videoPath) {
        await supabase.storage.from('aulas-videos').remove([material.video_path]);
      }

      showToast('Exercício atualizado com sucesso!', 'success');
      closeModal();
      await loadMateriais();
    } catch (err) {
      showToast(err.message || 'Erro ao atualizar exercício.', 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Salvar Alterações';
    }
  });

  openModal(`Editar: ${material.titulo}`, form);
}

function openAvaliarMaterialModal(material) {
  const allAlunos = getAlunosCache().filter((a) => a.ativo !== false);
  const specificIds = Array.isArray(material.destinatarios_ids) && material.destinatarios_ids.length > 0
    ? material.destinatarios_ids
    : material.aluno_id
      ? [material.aluno_id]
      : [];

  const targetAlunos =
    specificIds.length > 0
      ? allAlunos.filter((a) => specificIds.includes(a.id))
      : material.instrumento === 'Todos'
        ? allAlunos
        : allAlunos.filter(
            (a) => (a.instrumento || '').toLowerCase() === (material.instrumento || '').toLowerCase()
          );

  const wrapper = document.createElement('div');

  if (targetAlunos.length === 0) {
    wrapper.innerHTML = `
      <p class="text-sm text-muted">Nenhum aluno ativo encontrado para este material.</p>
      <button type="button" id="eval-close-btn" class="btn btn-secondary w-full mt-4">Fechar</button>
    `;
    wrapper.querySelector('#eval-close-btn')?.addEventListener('click', closeModal);
    openModal(`Avaliações: ${material.titulo}`, wrapper);
    return;
  }

  const notice = !progressoTableAvailable
    ? `<div class="mb-3 text-xs" style="padding: 0.65rem; border-radius: var(--radius-md); background: #fffbeb; color: #92400e; border: 1px solid #fde68a;">
         Execute <code>supabase/update-v5.sql</code> no Supabase para sincronizar avaliações com os alunos na nuvem.
       </div>`
    : '';

  wrapper.innerHTML = `
    ${notice}
    <p class="text-xs text-muted mb-3">
      Veja quem marcou como concluído e envie uma avaliação com estrelas e comentário de incentivo.
    </p>
    <div class="flex flex-col gap-3">
      ${targetAlunos
        .map((aluno) => {
          const prog = progressoCache.find(
            (p) => p.material_id === material.id && p.aluno_id === aluno.id
          );
          const stars = Number(prog?.professor_estrelas || 0);
          return `
            <div class="card" style="padding: 0.85rem;" data-eval-card="${aluno.id}">
              <div class="flex items-center justify-between gap-2 mb-2">
                <div>
                  <div class="font-bold text-sm text-brand">${escapeHtml(aluno.nome)}</div>
                  <div class="text-xs text-muted">${escapeHtml(aluno.instrumento)}</div>
                </div>
                <span class="badge ${prog?.concluido ? 'badge-pago' : 'badge-pendente'}">
                  ${prog?.concluido ? '⭐ Aluno concluiu' : 'Em andamento'}
                </span>
              </div>

              <div class="flex items-center justify-between gap-2 mb-2">
                <span class="text-xs font-semibold text-muted">Sua nota:</span>
                <div class="star-picker" data-stars-for="${aluno.id}" data-value="${stars}">
                  ${[1, 2, 3, 4, 5]
                    .map(
                      (n) =>
                        `<button type="button" class="star-pick-btn ${n <= stars ? 'is-filled' : ''}" data-star-val="${n}" aria-label="${n} estrelas">★</button>`
                    )
                    .join('')}
                </div>
              </div>

              <div class="flex gap-2">
                <input
                  type="text"
                  class="form-input"
                  style="padding: 0.45rem 0.65rem; font-size: 0.8125rem;"
                  data-feedback-for="${aluno.id}"
                  value="${escapeHtml(prog?.professor_feedback || '')}"
                  placeholder="Mensagem de incentivo ou dica..."
                />
                <button type="button" class="btn btn-primary btn-sm" data-save-eval="${aluno.id}">
                  Salvar
                </button>
              </div>
            </div>`;
        })
        .join('')}
    </div>
  `;

  wrapper.addEventListener('click', async (e) => {
    const starBtn = e.target.closest('.star-pick-btn');
    if (starBtn) {
      const picker = starBtn.closest('.star-picker');
      const val = Number(starBtn.dataset.starVal);
      picker.dataset.value = String(val);
      picker.querySelectorAll('.star-pick-btn').forEach((b) => {
        b.classList.toggle('is-filled', Number(b.dataset.starVal) <= val);
      });
      return;
    }

    const saveBtn = e.target.closest('[data-save-eval]');
    if (saveBtn) {
      const alunoId = saveBtn.dataset.saveEval;
      const card = wrapper.querySelector(`[data-eval-card="${alunoId}"]`);
      const stars = Number(card.querySelector(`[data-stars-for="${alunoId}"]`)?.dataset.value || 0);
      const feedback = card.querySelector(`[data-feedback-for="${alunoId}"]`)?.value.trim() || null;

      if (stars < 1 || stars > 5) {
        showToast('Escolha de 1 a 5 estrelas antes de salvar.', 'error');
        return;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = '...';

      const payload = {
        material_id: material.id,
        aluno_id: alunoId,
        professor_estrelas: stars,
        professor_feedback: feedback,
        avaliado_at: new Date().toISOString(),
      };

      if (progressoTableAvailable) {
        const { error } = await supabase
          .from('materiais_progresso')
          .upsert(payload, { onConflict: 'material_id,aluno_id' });

        if (error) {
          if (isMissingTableError(error)) {
            progressoTableAvailable = false;
          } else {
            showToast(error.message || 'Erro ao salvar avaliação.', 'error');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar';
            return;
          }
        }
      }

      if (!progressoTableAvailable) {
        const local = readLocalProgresso();
        const idx = local.findIndex(
          (p) => p.material_id === material.id && p.aluno_id === alunoId
        );
        if (idx >= 0) {
          local[idx] = { ...local[idx], ...payload };
        } else {
          local.push({ id: `local-${Date.now()}`, concluido: false, ...payload });
        }
        writeLocalProgresso(local);
      }

      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvo ✓';
      showToast('Avaliação salva!', 'success');
      await loadProgresso();
      renderMateriaisList();
    }
  });

  openModal(`Avaliações: ${material.titulo}`, wrapper);
}

async function handleDeleteMaterial(btn) {
  if (!window.confirm('Deseja realmente excluir este material do acervo?')) return;

  const id = btn.dataset.deleteMaterial;
  const origem = btn.dataset.origem;
  const videoPath = btn.dataset.videoPath;

  const { error: dbError } = await supabase.from('materiais').delete().eq('id', id);
  if (dbError) {
    showToast('Erro ao excluir material.', 'error');
    return;
  }

  if (origem === 'storage' && videoPath) {
    await supabase.storage.from('aulas-videos').remove([videoPath]);
  }

  showToast('Material removido do acervo.', 'info');
  await loadMateriais();
}
