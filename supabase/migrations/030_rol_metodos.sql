-- Rol "metodos" (dic-2026): administra Métodos y Tiempos sin tocar el resto de la app.
-- Puede: editar tiempos, códigos y operaciones; cargar el PLANNING (pedidos y producción futura);
-- guardar los descartes de "Desde Bi-horario". Lee lo mismo que un usuario de solo lectura.
-- No puede: Bi-horario, Corte, Mi Marcador (histórico), Personal, programación del personal ni usuarios.

alter table perfiles drop constraint if exists perfiles_rol_check;
alter table perfiles add constraint perfiles_rol_check check (rol in ('admin', 'supervisor', 'visita', 'calidad', 'metodos'));

create or replace function es_metodos() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfiles where id = auth.uid() and rol = 'metodos')
$$;
revoke all on function es_metodos() from public, anon;
grant execute on function es_metodos() to authenticated;

-- Tablas de Métodos y Tiempos y del PLANNING: el rol métodos escribe igual que el admin.
do $$ declare t text; begin
  foreach t in array array['tiempos', 'codigos', 'operaciones', 'pedidos', 'planning'] loop
    execute format('drop policy if exists "metodos alta" on %I', t);
    execute format('drop policy if exists "metodos cambio" on %I', t);
    execute format('drop policy if exists "metodos borrado" on %I', t);
    execute format('create policy "metodos alta" on %I for insert to authenticated with check ((select es_metodos()))', t);
    execute format('create policy "metodos cambio" on %I for update to authenticated using ((select es_metodos())) with check ((select es_metodos()))', t);
    execute format('create policy "metodos borrado" on %I for delete to authenticated using ((select es_metodos()))', t);
  end loop;
end $$;

-- Config: solo las claves que usa Métodos y Tiempos y la carga del PLANNING.
drop policy if exists "metodos alta" on config;
drop policy if exists "metodos cambio" on config;
create policy "metodos alta" on config for insert to authenticated
  with check ((select es_metodos()) and clave in ('mt_bh_descartes', 'corte_planning', 'carga_pedidos'));
create policy "metodos cambio" on config for update to authenticated
  using ((select es_metodos()) and clave in ('mt_bh_descartes', 'corte_planning', 'carga_pedidos'))
  with check ((select es_metodos()) and clave in ('mt_bh_descartes', 'corte_planning', 'carga_pedidos'));
