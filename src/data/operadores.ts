import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Quantos operadores cada unidade tem. So o admin le perfis e papeis de
 * todos (RLS), entao a consulta so roda para ele: alimenta o aviso de
 * "unidade sem operador", em que chamado so e acompanhado pela gestao.
 */
export function useOperadoresPorUnidade(habilitado: boolean): Map<string, number> | null {
  const { data } = useQuery({
    queryKey: ["operadores-por-unidade"],
    enabled: habilitado,
    queryFn: async () => {
      const [{ data: papeis, error: e1 }, { data: perfis, error: e2 }] = await Promise.all([
        supabase.from("user_roles").select("user_id, role"),
        supabase.from("profiles").select("user_id, unidade_id"),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;

      const papeisDe = new Map<string, Set<string>>();
      (papeis ?? []).forEach((p) => {
        const s = papeisDe.get(p.user_id) ?? new Set<string>();
        s.add(p.role);
        papeisDe.set(p.user_id, s);
      });

      // Mesma regra do isOperador: operador que tambem e admin/gestor nao conta.
      const porUnidade = new Map<string, number>();
      (perfis ?? []).forEach((p) => {
        const r = papeisDe.get(p.user_id);
        if (!p.unidade_id || !r?.has("operador") || r.has("admin") || r.has("gestor")) return;
        porUnidade.set(p.unidade_id, (porUnidade.get(p.unidade_id) ?? 0) + 1);
      });
      return porUnidade;
    },
  });
  return data ?? null;
}
