import {
  supabase,
  showToast,
  formatDate,
  escapeHtml,
} from './supabase-client.js';
import { getAlunosCache } from './alunos.js';

let currentProfile = null;
let selectedInstrumento = null;
let groupMembers = [];
let groupMessages = [];
let groupMaterials = [];
let muralTableAvailable = true;

export const INSTRUMENT_GROUPS = [
  {
    key: 'Baixo',
    nome: 'Contrabaixistas',
    icon: '🎸',
    desc: 'Groove, linhas de baixo, levadas e técnica de contrabaixo.',
  },
  {
    key: 'Violão',
    nome: 'Violonistas',
    icon: '🎻',
    desc: 'Dedilhados, batidas, harmonias e repertório no violão.',
  },
  {
    key: 'Canto',
    nome: 'Cantores',
    icon: '🎤',
    desc: 'Aquecimento vocal, respiração, afinação e interpretação.',
  },
  {
    key: 'Guitarra',
    nome: 'Guitarristas',
    icon: '⚡',
    desc: 'Riffs, timbres, escalas, solos e base na guitarra.',
  },
  {
    key: 'Piano/Teclado',
    nome: 'Pianistas & Tecladistas',
    icon: '🎹',
    desc: 'Acordes, inversões, pads, condução e leitura.',
  },
  {
    key: 'Bateria',
    nome: 'Bateristas',
    icon: '🥁',
    desc: 'Rudimentos, viradas, metrônomo e independência rítmica.',
  },
  {
    key: 'Outro',
    nome: 'Outros Instrumentos',
    icon: '🎵',
    desc: 'Espaço dedicado aos demais instrumentos da escola.',
  },
];

function getGroupMeta(instrumentoKey) {
  return (
    INSTRUMENT_GROUPS.find(
      (g) => g.key.toLowerCase() === String(instrumentoKey || '').trim().toLowerCase()
    ) || {
      key: instrumentoKey || 'Outro',
      nome: instrumentoKey || 'Grupo do Instrumento',
      icon: '🎵',
      desc: 'Área exclusiva de membros do seu instrumento.',
    }
  );
}

export function initGruposModule(profile) {
  currentProfile = profile;
  selectedInstrumento =
    profile.role === 'professor'
      ? INSTRUMENT_GROUPS[0].key
      : profile.instrumento || 'Canto';

  renderGruposView();
  loadActiveGroupData();

  window.addEventListener('grupos:refresh', loadActiveGroupData);
  window.addEventListener('alunos:loaded', () => {
    if (currentProfile?.role === 'professor') {
      renderGroupCards();
      loadActiveGroupData();
    }
  });
}

function renderGruposView() {
  const root = document.getElementById('tab-grupos');
  if (!root) return;

  const isProf = currentProfile.role === 'professor';

  root.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div>
        <h2 class="text-lg font-bold text-brand">
          ${isProf ? 'Grupos por Instrumento (Área de Membros)' : 'Minha Área de Membros'}
        </h2>
        <p class="text-sm text-muted">
          ${
            isProf
              ? 'Como professor, você pode entrar em todos os grupos para acompanhar alunos, avisos e materiais.'
              : 'Espaço exclusivo dos alunos do mesmo instrumento.'
          }
        </p>
      </div>
      <button type="button" id="grupos-refresh-btn" class="btn btn-secondary btn-sm">Atualizar</button>
    </div>

    ${
      isProf
        ? `<div id="grupos-switcher" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6"></div>`
        : ''
    }

    <div id="grupo-active-workspace"></div>
  `;

  if (isProf) {
    renderGroupCards();
  }

  root.addEventListener('click', handleGruposClick);
  root.addEventListener('submit', handleMuralSubmit);
}

function renderGroupCards() {
  const switcher = document.getElementById('grupos-switcher');
  if (!switcher) return;

  const alunos = getAlunosCache().filter((a) => a.ativo !== false);

  switcher.innerHTML = INSTRUMENT_GROUPS.map((g) => {
    const count = alunos.filter(
      (a) => (a.instrumento || '').toLowerCase() === g.key.toLowerCase()
    ).length;
    const isActive = g.key.toLowerCase() === String(selectedInstrumento || '').toLowerCase();

    return `
      <button type="button" class="group-card ${isActive ? 'is-active' : ''}" data-enter-group="${g.key}">
        <div class="flex items-center justify-between gap-2 w-full">
          <span style="font-size: 1.35rem;">${g.icon}</span>
          <span class="badge badge-brand">${count} aluno(s)</span>
        </div>
        <div>
          <div class="font-bold text-sm text-brand">${escapeHtml(g.nome)}</div>
          <div class="text-xs text-muted mt-1">${isActive ? 'Grupo aberto agora' : 'Entrar no grupo →'}</div>
        </div>
      </button>`;
  }).join('');
}

async function loadActiveGroupData() {
  if (!currentProfile || !selectedInstrumento) return;

  const isProf = currentProfile.role === 'professor';

  // 1. Membros do grupo
  if (isProf) {
    groupMembers = getAlunosCache().filter(
      (a) =>
        a.ativo !== false &&
        (a.instrumento || '').toLowerCase() === selectedInstrumento.toLowerCase()
    );
  } else {
    const { data: rpcMembers, error: rpcErr } = await supabase.rpc('get_group_members', {
      target_instrumento: selectedInstrumento,
    });
    if (!rpcErr && Array.isArray(rpcMembers)) {
      groupMembers = rpcMembers;
    } else {
      groupMembers = [
        {
          id: currentProfile.id,
          nome: currentProfile.nome,
          instrumento: currentProfile.instrumento,
        },
      ];
    }
  }

  // 2. Mensagens do mural do grupo
  const { data: msgData, error: msgErr } = await supabase
    .from('grupos_mensagens')
    .select('*')
    .ilike('instrumento', selectedInstrumento)
    .order('created_at', { ascending: false })
    .limit(40);

  if (msgErr) {
    const msg = String(msgErr.message || '');
    if (msgErr.code === '42P01' || msgErr.code === 'PGRST205' || msg.includes('grupos_mensagens')) {
      muralTableAvailable = false;
      groupMessages = [];
    }
  } else {
    muralTableAvailable = true;
    groupMessages = msgData || [];
  }

  // 3. Materiais específicos desse instrumento
  const { data: matData } = await supabase
    .from('materiais')
    .select('*')
    .ilike('instrumento', selectedInstrumento)
    .order('created_at', { ascending: false })
    .limit(12);

  groupMaterials = (matData || []).filter(
    (m) => !m.aluno_id && (!Array.isArray(m.destinatarios_ids) || m.destinatarios_ids.length === 0)
  );

  renderActiveWorkspace();
}

function renderActiveWorkspace() {
  const workspace = document.getElementById('grupo-active-workspace');
  if (!workspace) return;

  const meta = getGroupMeta(selectedInstrumento);
  const isProf = currentProfile.role === 'professor';

  workspace.innerHTML = `
    <div class="card card--brand mb-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="badge" style="background: rgba(255,255,255,0.16); color: #fff;">
            ${meta.icon} Área Exclusiva • ${escapeHtml(meta.key)}
          </span>
          <h3 class="text-2xl font-bold mt-2">${escapeHtml(meta.nome)}</h3>
          <p class="text-sm mt-1" style="opacity: 0.86;">${escapeHtml(meta.desc)}</p>
        </div>
        <div class="text-right">
          <div class="text-xs" style="opacity: 0.78;">Membros ativos</div>
          <div class="text-xl font-bold">${groupMembers.length}</div>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <!-- Mural do Grupo -->
      <div class="lg:col-span-2 card">
        <h4 class="text-base font-bold text-brand mb-1">Mural dos ${escapeHtml(meta.nome)}</h4>
        <p class="text-xs text-muted mb-4">Avisos do professor, dúvidas e troca de dicas entre membros do grupo.</p>

        ${
          !muralTableAvailable
            ? `<div class="mb-4 text-xs" style="padding: 0.75rem; border-radius: var(--radius-md); background: #fffbeb; color: #92400e; border: 1px solid #fde68a;">
                 Execute <code>supabase/update-v5.sql</code> no SQL Editor do Supabase para ativar o mural de mensagens e a lista completa de colegas do grupo.
               </div>`
            : `<form id="grupo-mural-form" class="mb-4">
                 <div class="flex gap-2">
                   <input
                     id="grupo-mural-input"
                     type="text"
                     class="form-input"
                     placeholder="${isProf ? `Enviar aviso para ${meta.nome}...` : 'Escreva uma dúvida ou dica para o grupo...'}"
                     required
                   />
                   <button type="submit" id="grupo-mural-submit" class="btn btn-primary">Enviar</button>
                 </div>
               </form>`
        }

        <div class="mural-feed">
          ${
            groupMessages.length === 0
              ? `<div class="empty-state" style="padding: 1.5rem;">
                   <p class="text-sm font-semibold">Nenhuma mensagem neste grupo ainda</p>
                   <p class="text-xs mt-1">Seja o primeiro a deixar um recado para ${escapeHtml(meta.nome)}!</p>
                 </div>`
              : groupMessages
                  .map((m) => {
                    const fromProf = m.autor_role === 'professor';
                    const canDelete = isProf || m.autor_id === currentProfile.id;
                    return `
                      <div class="mural-msg ${fromProf ? 'mural-msg--prof' : ''}">
                        <div class="flex items-center justify-between gap-2 mb-1">
                          <div class="flex items-center gap-2">
                            <span class="font-bold text-sm text-brand">${escapeHtml(m.autor_nome)}</span>
                            ${fromProf ? '<span class="badge badge-brand">Professor</span>' : ''}
                          </div>
                          <div class="flex items-center gap-2">
                            <span class="text-xs text-muted">${formatDate(m.created_at)}</span>
                            ${
                              canDelete
                                ? `<button type="button" class="text-xs font-semibold" style="background:none;border:none;color:var(--rose-600);cursor:pointer;" data-delete-msg="${m.id}">Excluir</button>`
                                : ''
                            }
                          </div>
                        </div>
                        <p class="text-sm">${escapeHtml(m.mensagem)}</p>
                      </div>`;
                  })
                  .join('')
          }
        </div>
      </div>

      <!-- Lateral: Membros + Materiais do Grupo -->
      <div class="flex flex-col gap-4">
        <div class="card">
          <h4 class="text-base font-bold text-brand mb-3">Membros do Grupo (${groupMembers.length})</h4>
          ${
            groupMembers.length === 0
              ? `<p class="text-xs text-muted">Nenhum aluno ativo cadastrado neste instrumento ainda.</p>`
              : `<div class="flex flex-wrap gap-2">
                   ${groupMembers
                     .map((m) => `<span class="member-pill">${meta.icon} ${escapeHtml(m.nome)}</span>`)
                     .join('')}
                 </div>`
          }
        </div>

        <div class="card">
          <h4 class="text-base font-bold text-brand mb-3">Materiais de ${escapeHtml(meta.key)}</h4>
          ${
            groupMaterials.length === 0
              ? `<p class="text-xs text-muted">Nenhum material público específico para ${escapeHtml(meta.key)} ainda.</p>`
              : `<div class="flex flex-col gap-2">
                   ${groupMaterials
                     .map(
                       (mat) => `
                       <div style="padding: 0.6rem 0.75rem; border-radius: var(--radius-md); background: var(--slate-50); border: 1px solid var(--slate-200);">
                         <div class="font-semibold text-sm text-brand">${escapeHtml(mat.titulo)}</div>
                         ${mat.descricao ? `<div class="text-xs text-muted mt-1">${escapeHtml(mat.descricao)}</div>` : ''}
                       </div>`
                     )
                     .join('')}
                 </div>`
          }
        </div>
      </div>
    </div>
  `;
}

async function handleGruposClick(e) {
  if (e.target.closest('#grupos-refresh-btn')) {
    await loadActiveGroupData();
    return;
  }

  const groupBtn = e.target.closest('[data-enter-group]');
  if (groupBtn && currentProfile.role === 'professor') {
    selectedInstrumento = groupBtn.dataset.enterGroup;
    renderGroupCards();
    await loadActiveGroupData();
    return;
  }

  const delBtn = e.target.closest('[data-delete-msg]');
  if (delBtn) {
    const id = delBtn.dataset.deleteMsg;
    const { error } = await supabase.from('grupos_mensagens').delete().eq('id', id);
    if (error) {
      showToast('Erro ao excluir mensagem.', 'error');
      return;
    }
    showToast('Mensagem removida.', 'info');
    await loadActiveGroupData();
  }
}

async function handleMuralSubmit(e) {
  if (e.target.id !== 'grupo-mural-form') return;
  e.preventDefault();

  const input = document.getElementById('grupo-mural-input');
  const submitBtn = document.getElementById('grupo-mural-submit');
  const text = input?.value.trim() || '';
  if (!text) return;

  submitBtn.disabled = true;
  submitBtn.textContent = '...';

  const { error } = await supabase.from('grupos_mensagens').insert({
    instrumento: selectedInstrumento,
    autor_id: currentProfile.id,
    autor_nome: currentProfile.nome,
    autor_role: currentProfile.role,
    mensagem: text,
  });

  submitBtn.disabled = false;
  submitBtn.textContent = 'Enviar';

  if (error) {
    showToast(error.message || 'Erro ao enviar mensagem no mural.', 'error');
    return;
  }

  input.value = '';
  await loadActiveGroupData();
}
