-- Rendimiento (nov-2026). La app se puso lenta por dos causas:
-- 1) Mi Marcador recalculaba todo el Bi-horario (≈25.000 registros) en cada consulta, 4-5 veces por
--    pantalla: portada ≈7 s, tarjeta ≈7 s. Ahora la eficiencia diaria queda guardada en mm_diario y se
--    recalcula una vez al día (5 a. m., hora Colombia) y cuando el admin carga el histórico en Excel.
--    La parte "hoy" de la tarjeta sigue en vivo (lee bh_registros directo).
-- 2) Permisos (RLS): las políticas "editar …" eran FOR ALL, así que también se evaluaban al LEER, fila
--    por fila, con una consulta a perfiles/turnos por cada fila. Y auth.role()/es_calidad() se
--    recalculaban por fila. Se separan en insert/update/delete y se envuelven en (select …), que
--    Postgres calcula una sola vez por consulta. Los permisos quedan exactamente iguales.

/* ---------- 1. Mi Marcador: tabla diaria ---------- */
create table if not exists mm_diario as select * from mm_eficiencia with no data;
create index if not exists mm_diario_cedula on mm_diario (cedula, fecha);
create index if not exists mm_diario_fecha on mm_diario (fecha, tipo);
alter table mm_diario enable row level security;
revoke all on mm_diario from anon, authenticated;

create or replace function mm_refrescar() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  -- Lo corre el programador (sin usuario) o el admin desde la app.
  if auth.uid() is not null and not es_admin() then raise exception 'solo admin'; end if;
  delete from mm_diario;
  insert into mm_diario select * from mm_eficiencia;
  get diagnostics n = row_count;
  insert into config (clave, valor, updated_at) values ('mm_diario_at', to_jsonb(now()), now())
    on conflict (clave) do update set valor = excluded.valor, updated_at = excluded.updated_at;
  return n;
end $$;
revoke all on function mm_refrescar() from public, anon;
grant execute on function mm_refrescar() to authenticated;

-- Las funciones de Mi Marcador leen la tabla diaria en vez de la vista.
do $$ declare f text; d text; begin
  foreach f in array array['mm_mes_actual()', 'mm_ranking_costura(date)', 'mm_tarjeta(text)'] loop
    d := pg_get_functiondef(f::regprocedure);
    execute replace(d, 'mm_eficiencia', 'mm_diario');
  end loop;
end $$;

select mm_refrescar();

create extension if not exists pg_cron;
select cron.unschedule('mm_refrescar') where exists (select 1 from cron.job where jobname = 'mm_refrescar');
select cron.schedule('mm_refrescar', '0 10 * * *', 'select public.mm_refrescar()');  -- 10:00 UTC = 5:00 a. m. Colombia

/* ---------- 2. Permisos más rápidos (mismas reglas) ---------- */
-- Lectura: auth.role() y es_calidad() una sola vez por consulta.
do $$ declare t text; begin
  foreach t in array array['bh_asignaciones','bh_bloques','bh_hojas','bh_pt','bh_pt_personas','bh_registros','bh_turnos',
                           'causas_tm','codigos','config','operaciones','operarios','pedidos','planning','programacion',
                           'supervisores','tiempos','turnos_def'] loop
    execute format('drop policy if exists "lectura autenticados" on %I', t);
    execute format($p$create policy "lectura autenticados" on %I for select using ((select auth.role()) = 'authenticated')$p$, t);
  end loop;
  foreach t in array array['operarios','mm_historico','programacion','bh_asignaciones','bh_registros','bh_pt','bh_pt_personas','tiempos','planning'] loop
    execute format('drop policy if exists "calidad sin acceso" on %I', t);
    execute format('create policy "calidad sin acceso" on %I as restrictive for select to authenticated using (not (select es_calidad()))', t);
  end loop;
end $$;

-- Escritura del Bi-horario: antes FOR ALL (también se evaluaba al leer, fila por fila). Ahora solo al escribir.
do $$ declare t text; n text; begin
  foreach t in array array['bh_asignaciones:editar asignaciones','bh_bloques:editar bloques','bh_hojas:editar hojas',
                           'bh_pt:editar pt','bh_pt_personas:editar pt personas','bh_registros:editar registros'] loop
    n := split_part(t, ':', 2); t := split_part(t, ':', 1);
    execute format('drop policy if exists %I on %I', n, t);
    execute format('create policy %I on %I for insert with check (puede_editar_turno(turno_id))', n || ' (alta)', t);
    execute format('create policy %I on %I for update using (puede_editar_turno(turno_id)) with check (puede_editar_turno(turno_id))', n || ' (cambio)', t);
    execute format('create policy %I on %I for delete using (puede_editar_turno(turno_id))', n || ' (borrado)', t);
  end loop;
end $$;

-- Escritura solo admin: antes FOR ALL (y en varias, una consulta a perfiles por fila).
do $$ declare t text; begin
  foreach t in array array['causas_tm','codigos','config','operaciones','pedidos','planning','programacion','supervisores','tiempos','turnos_def','mm_historico'] loop
    execute format('drop policy if exists "escritura admin" on %I', t);
    execute format('create policy "admin alta" on %I for insert with check ((select es_admin()))', t);
    execute format('create policy "admin cambio" on %I for update using ((select es_admin())) with check ((select es_admin()))', t);
    execute format('create policy "admin borrado" on %I for delete using ((select es_admin()))', t);
  end loop;
end $$;
drop policy if exists "lectura staff" on mm_historico;
create policy "lectura staff" on mm_historico for select using ((select es_staff()));

-- Corte de componentes.
drop policy if exists "admin edita" on corte_maquinas;
create policy "admin alta" on corte_maquinas for insert to authenticated with check ((select es_admin()));
create policy "admin cambio" on corte_maquinas for update to authenticated using ((select es_admin())) with check ((select es_admin()));
create policy "admin borrado" on corte_maquinas for delete to authenticated using ((select es_admin()));
do $$ declare t text; begin
  foreach t in array array['corte_registros','corte_personas'] loop
    execute format('drop policy if exists "lectura" on %I', t);
    execute format('create policy "lectura" on %I for select to authenticated using (not (select es_calidad()))', t);
    execute format('drop policy if exists "staff edita" on %I', t);
    execute format('create policy "staff alta" on %I for insert to authenticated with check ((select es_staff()))', t);
    execute format('create policy "staff cambio" on %I for update to authenticated using ((select es_staff())) with check ((select es_staff()))', t);
    execute format('create policy "staff borrado" on %I for delete to authenticated using ((select es_staff()))', t);
  end loop;
end $$;

-- Perfiles.
drop policy if exists "lectura propio perfil" on perfiles;
create policy "lectura propio perfil" on perfiles for select using ((select auth.uid()) = id);
drop policy if exists "admin ve perfiles" on perfiles;
create policy "admin ve perfiles" on perfiles for select using ((select es_admin()));
drop policy if exists "calidad solo su perfil" on perfiles;
create policy "calidad solo su perfil" on perfiles as restrictive for select to authenticated
  using (not (select es_calidad()) or id = (select auth.uid()));
drop policy if exists "admin edita perfiles" on perfiles;
create policy "admin edita perfiles" on perfiles for update using ((select es_admin())) with check ((select es_admin()));

-- Índices que faltaban en uniones frecuentes.
create index if not exists bh_bloques_hoja on bh_bloques (hoja_id);
create index if not exists bh_asignaciones_cedula on bh_asignaciones (cedula);
create index if not exists bh_turnos_fecha on bh_turnos (fecha);
