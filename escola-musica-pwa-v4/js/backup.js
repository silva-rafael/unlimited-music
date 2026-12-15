import {
  supabase,
  showToast,
  openModal,
} from './supabase-client.js';

let currentProfile = null;

export function initBackupModule(profile) {
  currentProfile = profile;
  if (profile?.role !== 'professor') return;

  document
    .getElementById('btn-export-backup')
    ?.addEventListener('click', openBackupExportModal);
}

async function safeFetchTable(tableName, orderColumn = 'created_at') {
  const { data, error } = await supabase
    .from(tableName)
    .select('*')
    .order(orderColumn, { ascending: false });

  if (error) {
    return { rows: [], available: false, error };
  }
  return { rows: data || [], available: true, error: null };
}

async function fetchBackupBundle() {
  const [
    profilesRes,
    pagamentosRes,
    materiaisRes,
    configRes,
    cifrasRes,
    progressoRes,
    gruposRes,
  ] = await Promise.all([
    safeFetchTable('profiles', 'nome'),
    safeFetchTable('pagamentos', 'mes_referencia'),
    safeFetchTable('materiais', 'created_at'),
    safeFetchTable('configuracoes', 'id'),
    safeFetchTable('cifras', 'created_at'),
    safeFetchTable('materiais_progresso', 'updated_at'),
    safeFetchTable('grupos_mensagens', 'created_at'),
  ]);

  if (!profilesRes.available && !pagamentosRes.available && !materiaisRes.available) {
    throw new Error('Não foi possível acessar as tabelas do banco de dados.');
  }

  return {
    exported_at: new Date().toISOString(),
    app: 'Unlimited Escola de Música',
    tables: {
      profiles: profilesRes.rows,
      pagamentos: pagamentosRes.rows,
      materiais: materiaisRes.rows,
      configuracoes: configRes.rows,
      cifras: cifrasRes.rows,
      materiais_progresso: progressoRes.rows,
      grupos_mensagens: gruposRes.rows,
    },
  };
}

function getDateStamp() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = Array.isArray(value) ? value.join('; ') : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(headers, rows) {
  const headerLine = headers.map((h) => escapeCsvCell(h.label)).join(',');
  const dataLines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(h.get(row))).join(',')
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

function downloadAlunosCsv(bundle) {
  const alunos = bundle.tables.profiles.filter((p) => p.role === 'aluno');
  const csv = buildCsv(
    [
      { label: 'ID', get: (r) => r.id },
      { label: 'Nome', get: (r) => r.nome },
      { label: 'Email', get: (r) => r.email },
      { label: 'Telefone', get: (r) => r.telefone },
      { label: 'Instrumento', get: (r) => r.instrumento },
      { label: 'Dia Aula', get: (r) => r.dia_aula },
      { label: 'Horario Aula', get: (r) => r.horario_aula },
      { label: 'Mensalidade', get: (r) => r.valor_mensalidade },
      { label: 'Ativo', get: (r) => (r.ativo === false ? 'Nao' : 'Sim') },
      { label: 'Criado Em', get: (r) => r.created_at },
    ],
    alunos
  );
  triggerDownload(`alunos-${getDateStamp()}.csv`, csv, 'text/csv;charset=utf-8;');
}

function downloadPagamentosCsv(bundle) {
  const profMap = new Map(bundle.tables.profiles.map((p) => [p.id, p]));
  const csv = buildCsv(
    [
      { label: 'ID', get: (r) => r.id },
      { label: 'Aluno', get: (r) => profMap.get(r.aluno_id)?.nome || r.aluno_id },
      { label: 'Instrumento', get: (r) => profMap.get(r.aluno_id)?.instrumento || '' },
      { label: 'Mes Referencia', get: (r) => r.mes_referencia },
      { label: 'Valor', get: (r) => r.valor },
      { label: 'Status', get: (r) => r.status },
      { label: 'Metodo', get: (r) => r.metodo_pagamento || 'pix' },
      { label: 'Observacao', get: (r) => r.observacao },
      { label: 'Data Envio', get: (r) => r.data_envio },
      { label: 'Data Confirmacao', get: (r) => r.data_confirmacao },
      { label: 'Criado Em', get: (r) => r.created_at },
    ],
    bundle.tables.pagamentos
  );
  triggerDownload(`pagamentos-${getDateStamp()}.csv`, csv, 'text/csv;charset=utf-8;');
}

function downloadMateriaisCsv(bundle) {
  const csv = buildCsv(
    [
      { label: 'ID', get: (r) => r.id },
      { label: 'Titulo', get: (r) => r.titulo },
      { label: 'Descricao', get: (r) => r.descricao },
      { label: 'Instrumento', get: (r) => r.instrumento },
      { label: 'Tipo', get: (r) => r.tipo_arquivo },
      { label: 'Origem', get: (r) => r.origem },
      { label: 'Link Drive/YouTube', get: (r) => r.drive_url },
      { label: 'Arquivo Storage', get: (r) => r.video_path },
      { label: 'Aluno Exclusivo ID', get: (r) => r.aluno_id },
      { label: 'Destinatarios IDs', get: (r) => r.destinatarios_ids },
      { label: 'Criado Em', get: (r) => r.created_at },
    ],
    bundle.tables.materiais
  );
  triggerDownload(`materiais-${getDateStamp()}.csv`, csv, 'text/csv;charset=utf-8;');
}

function openBackupExportModal() {
  if (currentProfile?.role !== 'professor') return;

  const wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <p class="text-sm text-muted mb-4">
      Baixe uma cópia de segurança dos dados atuais do aplicativo (alunos, mensalidades, materiais, configurações e cifras).
    </p>

    <div class="flex flex-col gap-3">
      <button type="button" class="btn btn-primary w-full" data-export-action="json">
        📦 Baixar Backup Completo (.JSON)
      </button>

      <div style="border-top: 1px solid var(--slate-200); padding-top: 0.75rem; margin-top: 0.25rem;">
        <div class="text-xs font-semibold text-muted mb-2" style="text-transform: uppercase; letter-spacing: 0.04em;">
          Exportar Planilhas Individuais (.CSV / Excel)
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button type="button" class="btn btn-secondary btn-sm" data-export-action="csv-alunos">
            🎸 Alunos (.CSV)
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-export-action="csv-pagamentos">
            💳 Pagamentos (.CSV)
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-export-action="csv-materiais">
            🎬 Materiais (.CSV)
          </button>
        </div>
      </div>

      <p id="backup-status-msg" class="text-xs text-muted mt-1"></p>
    </div>
  `;

  wrapper.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-export-action]');
    if (!btn) return;

    const action = btn.dataset.exportAction;
    const statusEl = wrapper.querySelector('#backup-status-msg');
    const allBtns = wrapper.querySelectorAll('button[data-export-action]');
    allBtns.forEach((b) => {
      b.disabled = true;
    });
    if (statusEl) statusEl.textContent = 'Coletando dados do Supabase...';

    try {
      const bundle = await fetchBackupBundle();
      const { profiles, pagamentos, materiais } = bundle.tables;
      const alunosCount = profiles.filter((p) => p.role === 'aluno').length;

      if (action === 'json') {
        triggerDownload(
          `backup-unlimited-musica-${getDateStamp()}.json`,
          JSON.stringify(bundle, null, 2),
          'application/json;charset=utf-8;'
        );
        showToast('Backup completo (.JSON) baixado!', 'success');
      } else if (action === 'csv-alunos') {
        downloadAlunosCsv(bundle);
        showToast('Planilha de alunos (.CSV) baixada!', 'success');
      } else if (action === 'csv-pagamentos') {
        downloadPagamentosCsv(bundle);
        showToast('Planilha de pagamentos (.CSV) baixada!', 'success');
      } else if (action === 'csv-materiais') {
        downloadMateriaisCsv(bundle);
        showToast('Planilha de materiais (.CSV) baixada!', 'success');
      }

      if (statusEl) {
        statusEl.textContent = `Pronto! ${alunosCount} aluno(s), ${pagamentos.length} pagamento(s) e ${materiais.length} material(is) exportados.`;
      }
    } catch (err) {
      showToast(err.message || 'Erro ao exportar backup.', 'error');
      if (statusEl) statusEl.textContent = 'Falha ao coletar os dados.';
    } finally {
      allBtns.forEach((b) => {
        b.disabled = false;
      });
    }
  });

  openModal('Exportar Backup dos Dados', wrapper);
}
