-- ============================================================================
-- Unlimited Escola de Música — Atualização v5
-- Novidades:
--   1. Pagamento em dinheiro (metodo_pagamento em pagamentos)
--   2. Destinatários múltiplos em materiais (destinatarios_ids)
--   3. Progresso / Estrela do aluno e Avaliação do professor (materiais_progresso)
--   4. Aba de Letras & Cifras prontas para impressão (cifras)
--   5. Grupos / Área de Membros por instrumento (grupos_mensagens + get_group_members)
-- Execute este script no SQL Editor do seu projeto Supabase.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PAGAMENTOS: método de pagamento (PIX ou Dinheiro)
-- ----------------------------------------------------------------------------
ALTER TABLE public.pagamentos
  ADD COLUMN IF NOT EXISTS metodo_pagamento text NOT NULL DEFAULT 'pix';

ALTER TABLE public.pagamentos
  DROP CONSTRAINT IF EXISTS pagamentos_metodo_pagamento_check;

ALTER TABLE public.pagamentos
  ADD CONSTRAINT pagamentos_metodo_pagamento_check
  CHECK (metodo_pagamento IN ('pix', 'dinheiro', 'outro'));

-- ----------------------------------------------------------------------------
-- 2. MATERIAIS: envio para múltiplos alunos específicos (sem enviar a todos)
-- ----------------------------------------------------------------------------
ALTER TABLE public.materiais
  ADD COLUMN IF NOT EXISTS destinatarios_ids uuid[];

CREATE INDEX IF NOT EXISTS idx_materiais_destinatarios_ids
  ON public.materiais USING GIN (destinatarios_ids);

DROP POLICY IF EXISTS "materiais_select_authorized" ON public.materiais;
CREATE POLICY "materiais_select_authorized"
  ON public.materiais FOR SELECT
  TO authenticated
  USING (
    public.is_professor()
    OR aluno_id = auth.uid()
    OR (destinatarios_ids IS NOT NULL AND auth.uid() = ANY(destinatarios_ids))
    OR (
      aluno_id IS NULL
      AND (destinatarios_ids IS NULL OR cardinality(destinatarios_ids) = 0)
      AND (
        lower(trim(instrumento)) = 'todos'
        OR lower(trim(instrumento)) = lower(trim((SELECT p.instrumento FROM public.profiles p WHERE p.id = auth.uid())))
      )
    )
  );

DROP POLICY IF EXISTS "aulas_videos_select_authorized" ON storage.objects;
CREATE POLICY "aulas_videos_select_authorized"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'aulas-videos'
    AND (
      public.is_professor()
      OR EXISTS (
        SELECT 1
        FROM public.materiais m
        WHERE m.video_path = name
          AND (
            m.aluno_id = auth.uid()
            OR (m.destinatarios_ids IS NOT NULL AND auth.uid() = ANY(m.destinatarios_ids))
            OR (
              m.aluno_id IS NULL
              AND (m.destinatarios_ids IS NULL OR cardinality(m.destinatarios_ids) = 0)
              AND (
                lower(trim(m.instrumento)) = 'todos'
                OR lower(trim(m.instrumento)) = lower(trim((SELECT p.instrumento FROM public.profiles p WHERE p.id = auth.uid())))
              )
            )
          )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. INCENTIVO & AVALIAÇÃO: concluído/estrela do aluno + avaliação do professor
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.materiais_progresso (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  material_id uuid NOT NULL REFERENCES public.materiais(id) ON DELETE CASCADE,
  aluno_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  concluido boolean NOT NULL DEFAULT false,
  concluido_at timestamptz,
  professor_estrelas integer CHECK (professor_estrelas BETWEEN 1 AND 5),
  professor_feedback text,
  avaliado_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (material_id, aluno_id)
);

CREATE INDEX IF NOT EXISTS idx_materiais_progresso_material
  ON public.materiais_progresso(material_id);
CREATE INDEX IF NOT EXISTS idx_materiais_progresso_aluno
  ON public.materiais_progresso(aluno_id);

DROP TRIGGER IF EXISTS trg_materiais_progresso_updated_at ON public.materiais_progresso;
CREATE TRIGGER trg_materiais_progresso_updated_at
  BEFORE UPDATE ON public.materiais_progresso
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.prevent_progresso_tampering()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_professor() THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.professor_estrelas IS NOT NULL
         OR NEW.professor_feedback IS NOT NULL
         OR NEW.avaliado_at IS NOT NULL THEN
        RAISE EXCEPTION 'Apenas o professor pode registrar avaliações.';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.aluno_id IS DISTINCT FROM OLD.aluno_id
         OR NEW.material_id IS DISTINCT FROM OLD.material_id
         OR NEW.professor_estrelas IS DISTINCT FROM OLD.professor_estrelas
         OR NEW.professor_feedback IS DISTINCT FROM OLD.professor_feedback
         OR NEW.avaliado_at IS DISTINCT FROM OLD.avaliado_at THEN
        RAISE EXCEPTION 'Apenas o professor pode alterar avaliações.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_progresso_tampering ON public.materiais_progresso;
CREATE TRIGGER trg_prevent_progresso_tampering
  BEFORE INSERT OR UPDATE ON public.materiais_progresso
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_progresso_tampering();

ALTER TABLE public.materiais_progresso ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "progresso_select_own_or_prof" ON public.materiais_progresso;
CREATE POLICY "progresso_select_own_or_prof"
  ON public.materiais_progresso FOR SELECT
  TO authenticated
  USING (aluno_id = auth.uid() OR public.is_professor());

DROP POLICY IF EXISTS "progresso_insert_own_or_prof" ON public.materiais_progresso;
CREATE POLICY "progresso_insert_own_or_prof"
  ON public.materiais_progresso FOR INSERT
  TO authenticated
  WITH CHECK (aluno_id = auth.uid() OR public.is_professor());

DROP POLICY IF EXISTS "progresso_update_own_or_prof" ON public.materiais_progresso;
CREATE POLICY "progresso_update_own_or_prof"
  ON public.materiais_progresso FOR UPDATE
  TO authenticated
  USING (aluno_id = auth.uid() OR public.is_professor())
  WITH CHECK (aluno_id = auth.uid() OR public.is_professor());

DROP POLICY IF EXISTS "progresso_delete_prof_only" ON public.materiais_progresso;
CREATE POLICY "progresso_delete_prof_only"
  ON public.materiais_progresso FOR DELETE
  TO authenticated
  USING (public.is_professor());

-- ----------------------------------------------------------------------------
-- 4. ABA DE LETRAS & CIFRAS (prontas para impressão)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cifras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo text NOT NULL,
  artista text,
  tom text DEFAULT 'C',
  conteudo text NOT NULL,
  instrumento text NOT NULL DEFAULT 'Todos',
  destinatarios_ids uuid[],
  observacoes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cifras_instrumento ON public.cifras(instrumento);
CREATE INDEX IF NOT EXISTS idx_cifras_destinatarios_ids ON public.cifras USING GIN (destinatarios_ids);

DROP TRIGGER IF EXISTS trg_cifras_updated_at ON public.cifras;
CREATE TRIGGER trg_cifras_updated_at
  BEFORE UPDATE ON public.cifras
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.cifras ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cifras_select_authorized" ON public.cifras;
CREATE POLICY "cifras_select_authorized"
  ON public.cifras FOR SELECT
  TO authenticated
  USING (
    public.is_professor()
    OR (destinatarios_ids IS NOT NULL AND auth.uid() = ANY(destinatarios_ids))
    OR (
      (destinatarios_ids IS NULL OR cardinality(destinatarios_ids) = 0)
      AND (
        lower(trim(instrumento)) = 'todos'
        OR lower(trim(instrumento)) = lower(trim((SELECT p.instrumento FROM public.profiles p WHERE p.id = auth.uid())))
      )
    )
  );

DROP POLICY IF EXISTS "cifras_insert_prof_only" ON public.cifras;
CREATE POLICY "cifras_insert_prof_only"
  ON public.cifras FOR INSERT
  TO authenticated
  WITH CHECK (public.is_professor());

DROP POLICY IF EXISTS "cifras_update_prof_only" ON public.cifras;
CREATE POLICY "cifras_update_prof_only"
  ON public.cifras FOR UPDATE
  TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

DROP POLICY IF EXISTS "cifras_delete_prof_only" ON public.cifras;
CREATE POLICY "cifras_delete_prof_only"
  ON public.cifras FOR DELETE
  TO authenticated
  USING (public.is_professor());

-- ----------------------------------------------------------------------------
-- 5. GRUPOS / ÁREA DE MEMBROS POR INSTRUMENTO
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.grupos_mensagens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrumento text NOT NULL,
  autor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE DEFAULT auth.uid(),
  autor_nome text NOT NULL,
  autor_role text NOT NULL DEFAULT 'aluno',
  mensagem text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_grupos_mensagens_instrumento
  ON public.grupos_mensagens(instrumento, created_at DESC);

ALTER TABLE public.grupos_mensagens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "grupos_select_member_or_prof" ON public.grupos_mensagens;
CREATE POLICY "grupos_select_member_or_prof"
  ON public.grupos_mensagens FOR SELECT
  TO authenticated
  USING (
    public.is_professor()
    OR lower(trim(instrumento)) = lower(trim((SELECT p.instrumento FROM public.profiles p WHERE p.id = auth.uid())))
  );

DROP POLICY IF EXISTS "grupos_insert_member_or_prof" ON public.grupos_mensagens;
CREATE POLICY "grupos_insert_member_or_prof"
  ON public.grupos_mensagens FOR INSERT
  TO authenticated
  WITH CHECK (
    autor_id = auth.uid()
    AND (
      public.is_professor()
      OR lower(trim(instrumento)) = lower(trim((SELECT p.instrumento FROM public.profiles p WHERE p.id = auth.uid())))
    )
  );

DROP POLICY IF EXISTS "grupos_delete_own_or_prof" ON public.grupos_mensagens;
CREATE POLICY "grupos_delete_own_or_prof"
  ON public.grupos_mensagens FOR DELETE
  TO authenticated
  USING (public.is_professor() OR autor_id = auth.uid());

-- Lista apenas nomes e instrumentos dos membros ativos do grupo (sem expor dados privados)
CREATE OR REPLACE FUNCTION public.get_group_members(target_instrumento text)
RETURNS TABLE (
  id uuid,
  nome text,
  instrumento text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado.';
  END IF;

  IF NOT public.is_professor() THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND lower(trim(p.instrumento)) = lower(trim(target_instrumento))
    ) THEN
      RAISE EXCEPTION 'Acesso restrito ao grupo do seu instrumento.';
    END IF;
  END IF;

  RETURN QUERY
  SELECT p.id, p.nome, p.instrumento
  FROM public.profiles p
  WHERE p.role = 'aluno'
    AND p.ativo = true
    AND lower(trim(p.instrumento)) = lower(trim(target_instrumento))
  ORDER BY p.nome ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_group_members(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_group_members(text) TO authenticated;
