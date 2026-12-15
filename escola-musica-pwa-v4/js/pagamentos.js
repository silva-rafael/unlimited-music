import {
  supabase,
  PIX_CONFIG,
  getPixConfig,
  savePixConfig,
  showToast,
  formatCurrency,
  formatDate,
  escapeHtml,
  openModal,
  closeModal,
} from './supabase-client.js';

let currentProfile = null;
let pagamentosCache = [];
let pixConfigCache = { ...PIX_CONFIG };
let activeFilter = 'todos';
let activeMesFilter = 'todos';

const STATUS_LABELS = {
  pendente: 'Pendente',
  em_analise: 'Em Análise',
  pago: 'Pago',
};

function isCashPayment(p) {
  return p?.metodo_pagamento === 'dinheiro' || String(p?.observacao || '').includes('[Dinheiro]');
}

function cleanObservacaoText(obs) {
  return String(obs || '').replace(/^\[Dinheiro\]\s*/i, '').trim();
}

async function updatePagamentoSafe(pagamentoId, payload) {
  let { error } = await supabase.from('pagamentos').update(payload).eq('id', pagamentoId);
  if (error && String(error.message || '').includes('metodo_pagamento')) {
    const { metodo_pagamento: metodo, ...rest } = payload;
    if (metodo === 'dinheiro') {
      const baseObs = cleanObservacaoText(rest.observacao);
      rest.observacao = baseObs ? `[Dinheiro] ${baseObs}` : '[Dinheiro] Pago em dinheiro';
    }
    ({ error } = await supabase.from('pagamentos').update(rest).eq('id', pagamentoId));
  }
  return { error };
}

export function initPagamentosModule(profile) {
  currentProfile = profile;
  loadPagamentos();

  window.addEventListener('pagamentos:updated', loadPagamentos);

  if (profile.role === 'aluno') {
    document
      .getElementById('aluno-refresh-pagamentos')
      ?.addEventListener('click', loadPagamentos);

    const alunoList = document.getElementById('aluno-pagamentos-list');
    alunoList?.addEventListener('change', handleAlunoUploadChange);
    alunoList?.addEventListener('click', handleAlunoActionClick);
    return;
  }

  // Perfil Professor: filtros e ações
  document
    .getElementById('prof-pagamentos-filtros')
    ?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-status]');
      if (!chip) return;
      activeFilter = chip.dataset.status;
      document
        .querySelectorAll('#prof-pagamentos-filtros .chip')
        .forEach((c) => c.classList.toggle('is-active', c === chip));
      renderProfessorPagamentos();
    });

  document
    .getElementById('prof-filtro-mes')
    ?.addEventListener('change', (e) => {
      activeMesFilter = e.target.value;
      updateProfessorKpis();
      renderProfessorPagamentos();
    });

  document
    .getElementById('prof-pagamentos-list')
    ?.addEventListener('click', handleProfessorActionClick);

  document
    .getElementById('btn-config-pix')
    ?.addEventListener('click', openConfigPixModal);
}

export async function loadPagamentos() {
  if (!currentProfile) return;

  if (currentProfile.role === 'aluno') {
    const [{ data, error }, pixConfig] = await Promise.all([
      supabase
        .from('pagamentos')
        .select('*')
        .eq('aluno_id', currentProfile.id)
        .order('mes_referencia', { ascending: false }),
      getPixConfig(),
    ]);

    if (error) {
      showToast('Erro ao carregar mensalidades.', 'error');
      return;
    }
    pixConfigCache = pixConfig;
    pagamentosCache = data || [];
    renderAlunoPagamentos();
    return;
  }

  // Professor: carrega todos os pagamentos com dados do aluno e a configuração do PIX
  const [{ data, error }, pixConfig] = await Promise.all([
    supabase
      .from('pagamentos')
      .select('*, profiles:aluno_id (nome, instrumento, dia_aula, horario_aula, telefone)')
      .order('mes_referencia', { ascending: false })
      .order('created_at', { ascending: false }),
    getPixConfig(),
  ]);

  if (error) {
    showToast('Erro ao carregar pagamentos.', 'error');
    return;
  }

  pixConfigCache = pixConfig;
  pagamentosCache = data || [];
  populateMesFilter();
  updateProfessorKpis();
  renderProfessorPagamentos();
}

function populateMesFilter() {
  const select = document.getElementById('prof-filtro-mes');
  if (!select) return;

  const meses = [...new Set(pagamentosCache.map((p) => p.mes_referencia).filter(Boolean))];
  const current = activeMesFilter;

  select.innerHTML = '<option value="todos">Todos os meses</option>';
  meses.forEach((mes) => {
    const opt = document.createElement('option');
    opt.value = mes;
    opt.textContent = mes;
    select.appendChild(opt);
  });

  if (current !== 'todos' && meses.includes(current)) {
    select.value = current;
  } else {
    activeMesFilter = 'todos';
    select.value = 'todos';
  }
}

function getFilteredByMonth() {
  return activeMesFilter === 'todos'
    ? pagamentosCache
    : pagamentosCache.filter((p) => p.mes_referencia === activeMesFilter);
}

function updateProfessorKpis() {
  const baseList = getFilteredByMonth();
  const emAnaliseList = baseList.filter((p) => p.status === 'em_analise');
  const pendentesList = baseList.filter((p) => p.status === 'pendente');
  const pagosList = baseList.filter((p) => p.status === 'pago');

  const sumValor = (arr) => arr.reduce((acc, item) => acc + Number(item.valor || 0), 0);

  const elAnalise = document.getElementById('kpi-em-analise');
  const elPend = document.getElementById('kpi-pendentes');
  const elPagos = document.getElementById('kpi-pagos');
  const elAnaliseVal = document.getElementById('kpi-em-analise-valor');
  const elPendVal = document.getElementById('kpi-pendentes-valor');
  const elPagosVal = document.getElementById('kpi-pagos-valor');

  if (elAnalise) elAnalise.textContent = String(emAnaliseList.length);
  if (elPend) elPend.textContent = String(pendentesList.length);
  if (elPagos) elPagos.textContent = String(pagosList.length);

  if (elAnaliseVal) elAnaliseVal.textContent = formatCurrency(sumValor(emAnaliseList));
  if (elPendVal) elPendVal.textContent = formatCurrency(sumValor(pendentesList));
  if (elPagosVal) elPagosVal.textContent = formatCurrency(sumValor(pagosList));
}

/* ==========================================================================
   ALUNO: LISTAGEM, COPIAR PIX E UPLOAD COM COMPRESSÃO VIA <canvas>
   ========================================================================== */
function renderAlunoPagamentos() {
  const container = document.getElementById('aluno-pagamentos-list');
  if (!container) return;

  if (pagamentosCache.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <p class="font-semibold">Nenhuma mensalidade lançada ainda</p>
        <p class="text-sm mt-1">Assim que o professor gerar a cobrança do mês, ela aparecerá aqui.</p>
      </div>`;
    return;
  }

  const hasPix = Boolean(pixConfigCache?.chave);

  container.innerHTML = pagamentosCache
    .map((p) => {
      const canUpload = p.status !== 'pago';
      const cash = isCashPayment(p);
      const obsClean = cleanObservacaoText(p.observacao);
      return `
        <article class="card flex flex-col justify-between gap-4">
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-base text-brand">Ref. ${escapeHtml(p.mes_referencia)}</span>
              <div class="flex flex-wrap items-center gap-1">
                ${cash ? '<span class="badge badge-dinheiro">💵 Dinheiro</span>' : ''}
                <span class="badge badge-${p.status}">${STATUS_LABELS[p.status]}</span>
              </div>
            </div>
            <div class="text-2xl font-bold mt-2">${formatCurrency(p.valor)}</div>
            ${
              obsClean
                ? `<p class="text-xs mt-2" style="color: ${p.status === 'pendente' ? 'var(--rose-700)' : 'var(--slate-600)'};">Obs.: ${escapeHtml(obsClean)}</p>`
                : ''
            }
            ${
              p.data_envio
                ? `<p class="text-xs text-muted mt-1">${cash ? 'Informado em' : 'Comprovante enviado em'} ${formatDate(p.data_envio)}</p>`
                : ''
            }
            ${
              p.data_confirmacao
                ? `<p class="text-xs text-muted mt-1">Confirmado em ${formatDate(p.data_confirmacao)}</p>`
                : ''
            }
          </div>

          ${
            canUpload
              ? `
            <div class="flex flex-col gap-2">
              ${
                hasPix
                  ? `<button type="button" class="btn btn-secondary btn-sm w-full" data-copy-pix>
                      Copiar Chave PIX
                    </button>`
                  : ''
              }
              <button type="button" class="btn btn-secondary btn-sm w-full" data-informar-dinheiro="${p.id}">
                💵 Paguei em Dinheiro (Avisar Professor)
              </button>
              <div class="upload-box">
                <label class="form-label" for="upload-${p.id}" style="cursor: pointer; display: block;">
                  ${p.status === 'em_analise' ? 'Reenviar comprovante (Foto ou PDF)' : 'Enviar comprovante (Foto ou PDF)'}
                </label>
                <input
                  id="upload-${p.id}"
                  type="file"
                  accept="image/*,application/pdf"
                  data-pagamento-id="${p.id}"
                  class="w-full text-xs mt-2"
                />
              </div>
            </div>`
              : `<div class="text-xs font-semibold" style="color: var(--emerald-700);">
                  ${cash ? '💵 Pagamento em dinheiro confirmado pelo professor ✓' : 'Pagamento confirmado pelo professor ✓'}
                </div>`
          }
        </article>`;
    })
    .join('');
}

async function handleAlunoActionClick(e) {
  const copyBtn = e.target.closest('[data-copy-pix]');
  if (copyBtn && pixConfigCache?.chave) {
    try {
      await navigator.clipboard.writeText(pixConfigCache.chave);
      showToast(`Chave PIX copiada! (${pixConfigCache.beneficiario})`, 'success');
    } catch {
      showToast(`Chave PIX: ${pixConfigCache.chave}`, 'info');
    }
    return;
  }

  const cashBtn = e.target.closest('[data-informar-dinheiro]');
  if (cashBtn) {
    const pagamentoId = cashBtn.dataset.informarDinheiro;
    cashBtn.disabled = true;
    cashBtn.textContent = 'Avisando...';

    const { error } = await updatePagamentoSafe(pagamentoId, {
      status: 'em_analise',
      metodo_pagamento: 'dinheiro',
      data_envio: new Date().toISOString(),
      observacao: '[Dinheiro] Pagamento em dinheiro informado pelo aluno — aguardando confirmação.',
    });

    if (error) {
      showToast(error.message || 'Não foi possível avisar o pagamento em dinheiro.', 'error');
      cashBtn.disabled = false;
      cashBtn.textContent = '💵 Paguei em Dinheiro (Avisar Professor)';
      return;
    }

    showToast('Professor avisado! Assim que ele confirmar, o status mudará para Pago.', 'success');
    await loadPagamentos();
  }
}

/**
 * Comprime imagens no front-end usando <canvas> antes do upload ao Storage
 */
async function compressImageWithCanvas(file, maxDimension = 1280, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;

      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Falha ao comprimir imagem.'));
            return;
          }
          resolve(blob);
        },
        'image/jpeg',
        quality
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Arquivo de imagem inválido.'));
    };

    img.src = objectUrl;
  });
}

async function handleAlunoUploadChange(e) {
  const input = e.target;
  if (!input.matches('input[data-pagamento-id]')) return;

  const file = input.files?.[0];
  const pagamentoId = input.dataset.pagamentoId;
  if (!file || !pagamentoId) return;

  const existing = pagamentosCache.find((p) => p.id === pagamentoId);
  const oldPath = existing?.comprovante_path || null;

  try {
    showToast('Preparando comprovante...', 'info');
    let uploadBlob = file;
    let ext = 'pdf';
    let contentType = file.type;

    if (file.type.startsWith('image/')) {
      uploadBlob = await compressImageWithCanvas(file);
      ext = 'jpg';
      contentType = 'image/jpeg';
    } else if (file.type !== 'application/pdf') {
      showToast('Envie apenas imagem (JPG/PNG) ou PDF.', 'error');
      return;
    }

    const storagePath = `${currentProfile.id}/${pagamentoId}-${Date.now()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('comprovantes')
      .upload(storagePath, uploadBlob, {
        contentType,
        upsert: true,
      });

    if (uploadError) throw uploadError;

    // Aluno atualiza apenas para 'em_analise' (nunca 'pago')
    const { error: updateError } = await supabase
      .from('pagamentos')
      .update({
        comprovante_path: storagePath,
        status: 'em_analise',
        data_envio: new Date().toISOString(),
        observacao: null,
      })
      .eq('id', pagamentoId);

    if (updateError) {
      await supabase.storage.from('comprovantes').remove([storagePath]);
      throw updateError;
    }

    // Remove comprovante anterior para evitar arquivos órfãos no Storage
    if (oldPath && oldPath !== storagePath) {
      await supabase.storage.from('comprovantes').remove([oldPath]);
    }

    showToast('Comprovante enviado! Aguardando conferência do professor.', 'success');
    await loadPagamentos();
  } catch (err) {
    showToast(err.message || 'Erro ao enviar comprovante.', 'error');
  }
}

/* ==========================================================================
   PROFESSOR: CONFERÊNCIA, APROVAÇÃO, RECUSA E EXCLUSÃO
   ========================================================================== */
function renderProfessorPagamentos() {
  const container = document.getElementById('prof-pagamentos-list');
  if (!container) return;

  const byMonth = getFilteredByMonth();
  let list = byMonth;
  if (activeFilter === 'dinheiro') {
    list = byMonth.filter((p) => isCashPayment(p));
  } else if (activeFilter !== 'todos') {
    list = byMonth.filter((p) => p.status === activeFilter);
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <p class="font-semibold">Nenhum pagamento neste filtro</p>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map((p) => {
      const aluno = p.profiles || {};
      const cash = isCashPayment(p);
      const obsClean = cleanObservacaoText(p.observacao);
      return `
        <article class="card card--hover flex flex-col justify-between gap-3">
          <div>
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="font-bold text-base text-brand">${escapeHtml(aluno.nome || 'Aluno')}</h3>
                <p class="text-xs text-muted">
                  ${escapeHtml(aluno.instrumento || '')} • Ref. ${escapeHtml(p.mes_referencia)}
                </p>
              </div>
              <div class="flex flex-wrap gap-1" style="justify-content: flex-end;">
                ${cash ? '<span class="badge badge-dinheiro">💵 Dinheiro</span>' : ''}
                <span class="badge badge-${p.status}">${STATUS_LABELS[p.status]}</span>
              </div>
            </div>

            <div class="text-xl font-bold mt-2">${formatCurrency(p.valor)}</div>
            ${
              p.data_envio
                ? `<p class="text-xs text-muted mt-1">${cash ? 'Informado em' : 'Enviado em'} ${formatDate(p.data_envio)}</p>`
                : p.status === 'pago' && p.data_confirmacao
                  ? `<p class="text-xs text-muted mt-1">Confirmado em ${formatDate(p.data_confirmacao)}</p>`
                  : `<p class="text-xs text-muted mt-1">Aguardando envio do aluno</p>`
            }
            ${obsClean ? `<p class="text-xs text-muted mt-1">Obs.: ${escapeHtml(obsClean)}</p>` : ''}
          </div>

          <div class="flex flex-col gap-2 mt-2">
            ${
              p.comprovante_path
                ? `<button type="button" class="btn btn-secondary btn-sm w-full" data-ver-comprovante="${p.id}">
                    Ver Comprovante
                  </button>`
                : ''
            }
            ${
              p.status === 'em_analise'
                ? `
              <div class="flex gap-2">
                <button type="button" class="btn btn-success btn-sm flex-1" data-aprovar="${p.id}">
                  Aprovar (Dar OK)
                </button>
                <button type="button" class="btn btn-danger btn-sm flex-1" data-recusar="${p.id}">
                  Recusar
                </button>
              </div>`
                : ''
            }
            ${
              p.status !== 'pago'
                ? `<button type="button" class="btn btn-primary btn-sm w-full" data-confirmar-dinheiro="${p.id}">
                    💵 Confirmar Pagamento em Dinheiro
                  </button>`
                : ''
            }
            ${
              p.status === 'pendente'
                ? `<button type="button" class="btn btn-secondary btn-sm w-full" data-excluir-pagamento="${p.id}">
                    Excluir Cobrança
                  </button>`
                : ''
            }
          </div>
        </article>`;
    })
    .join('');
}

async function handleProfessorActionClick(e) {
  const verBtn = e.target.closest('[data-ver-comprovante]');
  if (verBtn) {
    const item = pagamentosCache.find((p) => p.id === verBtn.dataset.verComprovante);
    if (item?.comprovante_path) await previewComprovante(item);
    return;
  }

  const aprovarBtn = e.target.closest('[data-aprovar]');
  if (aprovarBtn) {
    const item = pagamentosCache.find((p) => p.id === aprovarBtn.dataset.aprovar);
    await aprovarPagamento(aprovarBtn.dataset.aprovar, isCashPayment(item) ? 'dinheiro' : 'pix');
    return;
  }

  const dinheiroBtn = e.target.closest('[data-confirmar-dinheiro]');
  if (dinheiroBtn) {
    const item = pagamentosCache.find((p) => p.id === dinheiroBtn.dataset.confirmarDinheiro);
    if (item) openConfirmarDinheiroModal(item);
    return;
  }

  const recusarBtn = e.target.closest('[data-recusar]');
  if (recusarBtn) {
    openRecusaModal(recusarBtn.dataset.recusar);
    return;
  }

  const excluirBtn = e.target.closest('[data-excluir-pagamento]');
  if (excluirBtn) {
    await excluirPagamento(excluirBtn.dataset.excluirPagamento);
  }
}

async function previewComprovante(pagamento) {
  const { data, error } = await supabase.storage
    .from('comprovantes')
    .createSignedUrl(pagamento.comprovante_path, 300);

  if (error || !data?.signedUrl) {
    showToast('Não foi possível abrir o comprovante.', 'error');
    return;
  }

  const isPdf = pagamento.comprovante_path.toLowerCase().endsWith('.pdf');
  const alunoNome = pagamento.profiles?.nome || 'Aluno';

  if (isPdf) {
    openModal(
      `Comprovante — ${alunoNome}`,
      `<p class="text-sm text-muted mb-4">Arquivo PDF enviado pelo aluno.</p>
       <a href="${data.signedUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-primary w-full">
         Abrir PDF em Nova Aba
       </a>`
    );
  } else {
    openModal(
      `Comprovante — ${alunoNome}`,
      `<img src="${data.signedUrl}" alt="Comprovante de pagamento" class="receipt-preview" />`
    );
  }
}

async function aprovarPagamento(pagamentoId, metodo = 'pix') {
  const { error } = await updatePagamentoSafe(pagamentoId, {
    status: 'pago',
    metodo_pagamento: metodo,
    data_confirmacao: new Date().toISOString(),
    observacao: metodo === 'dinheiro' ? '[Dinheiro] Recebido em dinheiro' : null,
  });

  if (error) {
    showToast('Erro ao aprovar pagamento.', 'error');
    return;
  }

  showToast('Pagamento aprovado!', 'success');
  await loadPagamentos();
}

function openConfirmarDinheiroModal(pagamento) {
  const alunoNome = pagamento.profiles?.nome || 'Aluno';
  const form = document.createElement('form');
  form.innerHTML = `
    <p class="text-sm text-muted mb-4">
      Confirmar recebimento em <strong>dinheiro</strong> de <strong>${escapeHtml(alunoNome)}</strong>
      referente a <strong>${escapeHtml(pagamento.mes_referencia)}</strong> no valor de
      <strong>${formatCurrency(pagamento.valor)}</strong>.
    </p>
    <div class="form-group">
      <label class="form-label" for="m-dinheiro-obs">Observação (opcional)</label>
      <input
        id="m-dinheiro-obs"
        type="text"
        class="form-input"
        value="Pago em dinheiro na aula"
        placeholder="Ex.: Pago em dinheiro na aula de terça"
      />
    </div>
    <div class="flex gap-2 mt-4">
      <button type="button" id="m-dinheiro-cancel" class="btn btn-secondary flex-1">Cancelar</button>
      <button type="submit" class="btn btn-success flex-1">💵 Confirmar Recebimento</button>
    </div>
  `;

  form.querySelector('#m-dinheiro-cancel')?.addEventListener('click', closeModal);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const obs = form.querySelector('#m-dinheiro-obs')?.value.trim() || 'Pago em dinheiro';
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Confirmando...';

    const { error } = await updatePagamentoSafe(pagamento.id, {
      status: 'pago',
      metodo_pagamento: 'dinheiro',
      data_confirmacao: new Date().toISOString(),
      observacao: `[Dinheiro] ${obs}`,
    });

    if (error) {
      showToast(error.message || 'Erro ao confirmar pagamento em dinheiro.', 'error');
      btn.disabled = false;
      btn.textContent = '💵 Confirmar Recebimento';
      return;
    }

    closeModal();
    showToast('Pagamento em dinheiro confirmado!', 'success');
    await loadPagamentos();
  });

  openModal('Confirmar Pagamento em Dinheiro', form);
}

function openRecusaModal(pagamentoId) {
  const form = document.createElement('form');
  form.innerHTML = `
    <div class="form-group">
      <label class="form-label" for="m-recusa-motivo">Motivo da recusa (exibido ao aluno)</label>
      <textarea
        id="m-recusa-motivo"
        class="form-textarea"
        placeholder="Ex.: Comprovante ilegível ou valor divergente. Envie novamente."
      ></textarea>
    </div>
    <button type="submit" class="btn btn-danger w-full mt-2">Confirmar Recusa</button>
  `;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const motivo =
      form.querySelector('#m-recusa-motivo').value.trim() ||
      'Comprovante recusado. Envie novamente.';

    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Salvando...';

    const { error } = await supabase
      .from('pagamentos')
      .update({
        status: 'pendente',
        observacao: motivo,
      })
      .eq('id', pagamentoId);

    if (error) {
      showToast('Erro ao recusar pagamento.', 'error');
      btn.disabled = false;
      btn.textContent = 'Confirmar Recusa';
      return;
    }

    closeModal();
    showToast('Pagamento devolvido como pendente.', 'info');
    await loadPagamentos();
  });

  openModal('Recusar Comprovante', form);
}

async function excluirPagamento(pagamentoId) {
  if (!window.confirm('Deseja realmente excluir esta cobrança pendente?')) return;

  const item = pagamentosCache.find((p) => p.id === pagamentoId);
  const { error } = await supabase.from('pagamentos').delete().eq('id', pagamentoId);

  if (error) {
    showToast('Erro ao excluir cobrança.', 'error');
    return;
  }

  if (item?.comprovante_path) {
    await supabase.storage.from('comprovantes').remove([item.comprovante_path]);
  }

  showToast('Cobrança removida.', 'info');
  await loadPagamentos();
}

/* ==========================================================================
   PROFESSOR: CONFIGURAÇÃO DA CHAVE PIX DO SISTEMA
   ========================================================================== */
async function openConfigPixModal() {
  const latest = await getPixConfig();
  pixConfigCache = latest;

  const avisoFallback = latest.fromFallback
    ? `<div class="mb-4 text-xs" style="padding: 0.75rem; border-radius: var(--radius-md); background: #fffbeb; color: #92400e; border: 1px solid #fde68a;">
         A tabela <strong>configuracoes</strong> ainda não foi encontrada no Supabase. Execute o script <code>supabase/update-v4.sql</code> no SQL Editor do Supabase para salvar alterações pelo painel.
       </div>`
    : '';

  const html = `
    ${avisoFallback}
    <form id="form-config-pix">
      <div class="form-group">
        <label class="form-label" for="pix-chave-input">Chave PIX</label>
        <input
          id="pix-chave-input"
          type="text"
          class="form-input"
          value="${escapeHtml(latest.chave)}"
          placeholder="CPF, CNPJ, E-mail, Telefone ou Chave Aleatória"
        />
        <p class="text-xs text-muted mt-1">
          Exibida no botão "Copiar Chave PIX" para os alunos com mensalidade pendente. Deixe em branco para ocultar o botão.
        </p>
      </div>

      <div class="form-group">
        <label class="form-label" for="pix-beneficiario-input">Nome do Beneficiário</label>
        <input
          id="pix-beneficiario-input"
          type="text"
          class="form-input"
          value="${escapeHtml(latest.beneficiario)}"
          placeholder="Ex.: Unlimited Escola de Música"
          required
        />
      </div>

      <div class="flex gap-2 justify-end mt-4">
        <button type="button" class="btn btn-secondary" id="pix-cancel-btn">Cancelar</button>
        <button type="submit" class="btn btn-primary" id="pix-save-btn">Salvar Chave PIX</button>
      </div>
    </form>
  `;

  openModal('Configurar Chave PIX', html);

  document.getElementById('pix-cancel-btn')?.addEventListener('click', closeModal);
  document.getElementById('form-config-pix')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const chave = document.getElementById('pix-chave-input')?.value.trim() || '';
    const beneficiario = document.getElementById('pix-beneficiario-input')?.value.trim() || '';
    const saveBtn = document.getElementById('pix-save-btn');

    if (!beneficiario) {
      showToast('Informe o nome do beneficiário.', 'error');
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';

    try {
      pixConfigCache = await savePixConfig({ chave, beneficiario });
      showToast(
        pixConfigCache.chave
          ? 'Chave PIX atualizada com sucesso!'
          : 'Chave PIX removida (botão oculto para os alunos).',
        'success'
      );
      closeModal();
    } catch (err) {
      showToast(
        err.message || 'Erro ao salvar chave PIX. Verifique se o script supabase/update-v4.sql foi executado.',
        'error'
      );
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar Chave PIX';
    }
  });
}
