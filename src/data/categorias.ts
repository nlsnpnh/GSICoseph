// Categorias de chamado (public.chamado_categorias). Antes eram uma lista
// fixa no codigo; agora o admin inclui, renomeia e desativa em Configuracoes.
// Renomear propaga para os chamados (FK com ON UPDATE CASCADE no banco).
// A tabela e da migration 20261216120000 e ainda nao esta no types.ts
// gerado, por isso o `any` abaixo.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { queryClient } from "@/lib/queryClient";

export type CategoriaChamado = {
  id: string;
  nome: string;
  ativo: boolean;
  ordem: number;
};

const KEY = ["chamado-categorias"];
const tabela = () => (supabase as any).from("chamado_categorias");

export function useCategorias(): CategoriaChamado[] {
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const { data, error } = await tabela().select("id, nome, ativo, ordem").order("ordem").order("nome");
      if (error) throw error;
      return (data ?? []) as CategoriaChamado[];
    },
  });
  return data ?? [];
}

/** So as ativas, que sao as oferecidas ao abrir chamado. */
export function useCategoriasAtivas(): CategoriaChamado[] {
  return useCategorias().filter((c) => c.ativo);
}

const invalidate = () => {
  queryClient.invalidateQueries({ queryKey: KEY });
  // O nome renomeado aparece nos chamados ja abertos.
  queryClient.invalidateQueries({ queryKey: ["chamados"] });
};

export async function addCategoria(nome: string, ordem: number) {
  const { error } = await tabela().insert({ nome: nome.trim(), ordem });
  if (error) throw error;
  invalidate();
}

export async function updateCategoria(id: string, d: Partial<Omit<CategoriaChamado, "id">>) {
  const patch = d.nome !== undefined ? { ...d, nome: d.nome.trim() } : d;
  const { error } = await tabela().update(patch).eq("id", id);
  if (error) throw error;
  invalidate();
}
