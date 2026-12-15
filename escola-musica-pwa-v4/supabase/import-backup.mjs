/**
 * Script de importação do Backup Completo (.JSON) para um novo projeto Supabase.
 *
 * Pré-requisitos:
 *   1. No novo projeto Supabase, execute primeiro `schema.sql` no SQL Editor.
 *   2. Tenha em mãos a URL e a Service Role Key do NOVO projeto
 *      (Project Settings -> API -> service_role).
 *
 * Uso:
 *   SUPABASE_URL="https://SEU-NOVO-PROJETO.supabase.co" \
 *   SUPABASE_SERVICE_ROLE_KEY="SUA_SERVICE_ROLE_KEY" \
 *   TEMP_USER_PASSWORD="TrocarSenha123" \
 *   node escola-musica-pwa-v4/supabase/import-backup.mjs ./backup-unlimited-musica-2026-12-15.json
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TEMP_USER_PASSWORD = process.env.TEMP_USER_PASSWORD || 'Unlimited@2026';
const backupFileArg = process.argv[2];

if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !backupFileArg) {
  console.error(
    [
      'Uso incorreto. Informe as variáveis de ambiente e o caminho do arquivo .json:',
      '',
      '  SUPABASE_URL="https://xxxx.supabase.co" \\',
      '  SUPABASE_SERVICE_ROLE_KEY="eyJ..." \\',
      '  TEMP_USER_PASSWORD="SenhaInicial123" \\',
      '  node escola-musica-pwa-v4/supabase/import-backup.mjs ./backup.json',
    ].join('\n')
  );
  process.exit(1);
}

const headersJson = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};

async function ensureAuthUser(profile) {
  if (!profile?.id) return { status: 'skipped', reason: 'sem id' };
  const email = (profile.email || '').trim();
  if (!email) {
    return { status: 'skipped', reason: `perfil ${profile.id} sem email` };
  }

  // Verifica se o usuário já existe com esse UUID
  const checkRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${profile.id}`, {
    method: 'GET',
    headers: headersJson,
  });

  if (checkRes.ok) {
    return { status: 'exists' };
  }

  const createRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: headersJson,
    body: JSON.stringify({
      id: profile.id,
      email,
      password: TEMP_USER_PASSWORD,
      email_confirm: true,
      user_metadata: {
        nome: profile.nome || '',
        telefone: profile.telefone || null,
        instrumento: profile.instrumento || 'Canto',
        dia_aula: profile.dia_aula || null,
        horario_aula: profile.horario_aula || null,
        valor_mensalidade: profile.valor_mensalidade ?? 150,
      },
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    return { status: 'error', reason: `${createRes.status} ${errText}` };
  }

  return { status: 'created' };
}

async function upsertRows(table, rows, onConflict = 'id', chunkSize = 100) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { inserted: 0 };
  }

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`,
      {
        method: 'POST',
        headers: {
          ...headersJson,
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(chunk),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Erro ao importar tabela "${table}": ${res.status} ${errText}`);
    }
  }

  return { inserted: rows.length };
}

async function main() {
  const resolvedPath = path.resolve(process.cwd(), backupFileArg);
  const raw = await fs.readFile(resolvedPath, 'utf-8');
  const bundle = JSON.parse(raw);
  const tables = bundle?.tables || bundle;

  const profiles = Array.isArray(tables.profiles) ? tables.profiles : [];
  const configuracoes = Array.isArray(tables.configuracoes) ? tables.configuracoes : [];
  const materiais = Array.isArray(tables.materiais) ? tables.materiais : [];
  const pagamentos = Array.isArray(tables.pagamentos) ? tables.pagamentos : [];
  const cifras = Array.isArray(tables.cifras) ? tables.cifras : [];
  const progresso = Array.isArray(tables.materiais_progresso) ? tables.materiais_progresso : [];
  const grupos = Array.isArray(tables.grupos_mensagens) ? tables.grupos_mensagens : [];

  console.log(`Iniciando importação de ${resolvedPath}...`);

  // 1. Criar usuários no Auth preservando os UUIDs originais
  let createdAuth = 0;
  let existingAuth = 0;
  const validProfileIds = new Set();

  for (const p of profiles) {
    const result = await ensureAuthUser(p);
    if (result.status === 'created') {
      createdAuth += 1;
      validProfileIds.add(p.id);
    } else if (result.status === 'exists') {
      existingAuth += 1;
      validProfileIds.add(p.id);
    } else {
      console.warn(`Aviso Auth (${p.email || p.id}): ${result.reason}`);
    }
  }
  console.log(`Auth: ${createdAuth} criado(s), ${existingAuth} já existente(s).`);

  // 2. Configurações
  await upsertRows('configuracoes', configuracoes, 'id');
  console.log(`configuracoes: ${configuracoes.length} registro(s).`);

  // 3. Profiles (atualiza role, instrumento, valor_mensalidade, ativo, etc.)
  const cleanProfiles = profiles.filter((p) => validProfileIds.has(p.id));
  await upsertRows('profiles', cleanProfiles, 'id');
  console.log(`profiles: ${cleanProfiles.length} registro(s).`);

  // 4. Materiais
  const cleanMateriais = materiais.map((m) => ({
    ...m,
    aluno_id: m.aluno_id && validProfileIds.has(m.aluno_id) ? m.aluno_id : null,
    created_by: m.created_by && validProfileIds.has(m.created_by) ? m.created_by : null,
  }));
  await upsertRows('materiais', cleanMateriais, 'id');
  console.log(`materiais: ${cleanMateriais.length} registro(s).`);

  // 5. Pagamentos
  const cleanPagamentos = pagamentos.filter((p) => validProfileIds.has(p.aluno_id));
  await upsertRows('pagamentos', cleanPagamentos, 'id');
  console.log(`pagamentos: ${cleanPagamentos.length} registro(s).`);

  // 6. Cifras
  const cleanCifras = cifras.map((c) => ({
    ...c,
    created_by: c.created_by && validProfileIds.has(c.created_by) ? c.created_by : null,
  }));
  await upsertRows('cifras', cleanCifras, 'id');
  console.log(`cifras: ${cleanCifras.length} registro(s).`);

  // 7. Progresso & Avaliações
  const materialIds = new Set(cleanMateriais.map((m) => m.id));
  const cleanProgresso = progresso.filter(
    (pr) => validProfileIds.has(pr.aluno_id) && materialIds.has(pr.material_id)
  );
  await upsertRows('materiais_progresso', cleanProgresso, 'id');
  console.log(`materiais_progresso: ${cleanProgresso.length} registro(s).`);

  // 8. Mensagens dos Grupos
  const cleanGrupos = grupos.filter((g) => validProfileIds.has(g.autor_id));
  await upsertRows('grupos_mensagens', cleanGrupos, 'id');
  console.log(`grupos_mensagens: ${cleanGrupos.length} registro(s).`);

  console.log('\nImportação concluída com sucesso!');
  if (createdAuth > 0) {
    console.log(
      `Nota: Os ${createdAuth} usuário(s) recriados no Auth receberam a senha temporária definida em TEMP_USER_PASSWORD (ou podem usar "Esqueci minha senha").`
    );
  }
}

main().catch((err) => {
  console.error('\nFalha na importação:', err.message);
  process.exit(1);
});
