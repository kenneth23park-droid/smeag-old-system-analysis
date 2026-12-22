-- ════════════════════════════════════════════════════════════════
-- 학생 서류 링크(3.5) · 여권번호 수정(3.K2) — 2026-12-23
--   · app.student_docs     : 건강상태 파일·공인성적표의 구글 드라이브 공유 링크
--                            (s_idx 없음 = 유학원 등록신청 단계, ref 에 신청 참조)
--   · app.student_passport : 학생 정보 수정 화면의 여권번호(오버레이). legacy.student_info 는 조회 전용이라
--                            s_jumin 을 고치지 않고 여기 쌓은 값을 조회 때 우선 보여 준다.
--   규약: 멱등키(app.write_audit.idempotency_key UNIQUE, 재요청은 최초 응답 재생) · 감사로그 = write_audit.
--   legacy.* 쓰기 없음 · 추가형만 · 재실행 안전.
-- ════════════════════════════════════════════════════════════════
begin;

create table if not exists app.student_docs (
  id         bigserial primary key,
  s_idx      bigint,                                   -- null = 유학원 등록신청(학생번호 전)
  kind       text not null check (kind in ('health','score')),
  url        text not null check (url ~* '^https://(drive|docs)\.google\.com/'),
  ref        text,                                     -- 등록신청 참조(유학원·이름·출발일)
  created_by text,
  created_at timestamptz not null default now(),
  idem_key   text unique
);
create index if not exists student_docs_sidx on app.student_docs (s_idx, created_at desc);
comment on table app.student_docs is '학생 서류(건강상태·공인성적표) 구글 드라이브 공유 링크. 3.5 (2026-12-23)';

create table if not exists app.student_passport (
  s_idx      bigint primary key,
  passport   text not null default '',
  updated_by text,
  updated_at timestamptz not null default now()
);
comment on table app.student_passport is '여권번호 수정 오버레이(legacy.student_info.s_jumin 불변). 3.K2 (2026-12-23)';
revoke all on app.student_docs, app.student_passport from anon, authenticated;

-- 서류 링크 추가: p_docs = [{"kind":"health","url":"https://drive.google.com/..."}, ...]
create or replace function app.student_docs_add(
  p_key text, p_sidx bigint, p_docs jsonb, p_ref text default null, p_by text default 'admin')
returns jsonb language plpgsql security definer
set search_path to 'app','public'
as $$
declare v_item jsonb; v_kind text; v_url text; v_n int := 0; v_res jsonb; v_ids bigint[] := '{}'; v_id bigint;
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  if p_sidx is not null and not exists (select 1 from app.v_student_info where s_idx = p_sidx) then
    return jsonb_build_object('ok',false,'error','not_found','message',format('학생 #%s 없음',p_sidx));
  end if;
  if p_sidx is null and coalesce(btrim(p_ref),'') = '' then
    return jsonb_build_object('ok',false,'error','no_ref','message','학생번호 또는 신청 참조가 필요합니다.');
  end if;
  for v_item in select * from jsonb_array_elements(coalesce(p_docs,'[]'::jsonb)) loop
    v_kind := lower(coalesce(v_item->>'kind',''));
    v_url  := btrim(coalesce(v_item->>'url',''));
    if v_url = '' then continue; end if;
    if v_kind not in ('health','score') then
      return jsonb_build_object('ok',false,'error','bad_kind','message',format('서류 종류 오류: %s',v_kind));
    end if;
    if v_url !~* '^https://(drive|docs)\.google\.com/' or length(v_url) > 600 then
      return jsonb_build_object('ok',false,'error','bad_url','message','구글 드라이브 공유 링크(drive.google.com / docs.google.com)만 허용됩니다.');
    end if;
    insert into app.student_docs (s_idx, kind, url, ref, created_by, idem_key)
      values (p_sidx, v_kind, v_url, nullif(btrim(p_ref),''), p_by, p_key || ':' || v_kind)
      on conflict (idem_key) do nothing returning id into v_id;
    if v_id is not null then v_ids := v_ids || v_id; v_n := v_n + 1; end if;
  end loop;
  v_res := jsonb_build_object('ok',true,'s_idx',p_sidx,'added',v_n,'ids',to_jsonb(v_ids),'by',p_by,'at',now());
  insert into app.write_audit(idempotency_key,op,level,result,actor)
    values (p_key,'student_docs_add','ok',v_res,p_by) on conflict (idempotency_key) do nothing;
  return v_res;
end $$;
revoke all on function app.student_docs_add(text,bigint,jsonb,text,text) from public, anon, authenticated;

-- 여권번호 저장(오버레이). 빈 값 = 지움.
create or replace function app.student_passport_set(
  p_key text, p_sidx bigint, p_passport text, p_by text default 'admin')
returns jsonb language plpgsql security definer
set search_path to 'app','public'
as $$
declare v_old text; v_new text := upper(btrim(coalesce(p_passport,''))); v_nm text; v_res jsonb;
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  select coalesce(e_name, k_name, '') into v_nm from app.v_student_info where s_idx = p_sidx;
  if not found then
    return jsonb_build_object('ok',false,'error','not_found','message',format('학생 #%s 없음',p_sidx));
  end if;
  if v_new <> '' and v_new !~ '^[A-Z0-9]{6,9}$' then
    return jsonb_build_object('ok',false,'error','bad_passport','message','여권번호는 영문·숫자 6~9자입니다.');
  end if;
  select passport into v_old from app.student_passport where s_idx = p_sidx;
  insert into app.student_passport (s_idx, passport, updated_by, updated_at)
    values (p_sidx, v_new, p_by, now())
    on conflict (s_idx) do update set passport = excluded.passport, updated_by = excluded.updated_by, updated_at = now();
  v_res := jsonb_build_object('ok',true,'s_idx',p_sidx,'name',v_nm,'passport',v_new,'before',v_old,'by',p_by,'at',now());
  insert into app.write_audit(idempotency_key,op,level,result,actor)
    values (p_key,'student_passport_set','ok',v_res,p_by) on conflict (idempotency_key) do nothing;
  return v_res;
end $$;
revoke all on function app.student_passport_set(text,bigint,text,text) from public, anon, authenticated;

commit;
