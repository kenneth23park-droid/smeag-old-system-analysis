-- ============================================================================
-- 4.3 현지납부비 납부 입력 (2026-12-23) — 신전산 전용 원장 app.local_fee_payments
-- ----------------------------------------------------------------------------
--  · legacy.* 는 조회 전용. 현지납부 납부 기록은 이 새 테이블에만 쌓는다(추가형).
--  · 학생은 반드시 실제 명단(app.v_student_info)의 s_idx 로만 기록 — 자유 입력 이름 거부:
--      s_idx 가 명단에 없으면 NOT_IN_ROSTER, 입력 이름이 명단 영문/한글 이름과 다르면 NAME_MISMATCH.
--  · 멱등키(idem_key unique) — 같은 키 재요청은 최초 결과 재생(중복 저장 없음).
--  · 취소는 삭제가 아니라 voided=true(기록 보존). API 는 삭제성 요청으로 보고 비밀번호 재확인을 요구한다.
--  · 감사: app.admin_activity_log(kind=create/delete, action=local_fee_payment*) 에 남긴다.
--  · 4.2 미납 판정(api/data.js loadLocalfee)이 voided=false 기록을 '납부'로 인정한다.
-- ============================================================================
create table if not exists app.local_fee_payments (
  id           bigserial primary key,
  s_idx        integer      not null,
  student_name text         not null,               -- 명단 기준 이름(영문, 없으면 한글) — 저장 시 서버가 명단 값으로 채움
  amount       numeric(14,2) not null check (amount > 0),
  currency     text         not null default 'PHP',
  paid_at      date         not null,
  items        jsonb        not null default '[]'::jsonb,   -- ["SSP","VISA",...] 납부 항목(선택)
  memo         text,
  created_by   text,
  created_at   timestamptz  not null default now(),
  idem_key     text         not null,
  voided       boolean      not null default false,
  voided_by    text,
  voided_at    timestamptz,
  void_reason  text,
  source       text         not null default 'manual'      -- manual | csv
);
create unique index if not exists local_fee_payments_idem_uq on app.local_fee_payments (idem_key);
create index if not exists ix_local_fee_payments_sidx on app.local_fee_payments (s_idx) where not voided;
comment on table app.local_fee_payments is
  '현지납부비 납부 기록(신전산 전용, 4.3). s_idx 는 app.v_student_info 명단에 있는 학생만. voided=취소(삭제 대신).';
alter table app.local_fee_payments enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='app' and tablename='local_fee_payments' and policyname='svc_all') then
    create policy svc_all on app.local_fee_payments for all to service_role using (true) with check (true);
  end if;
end $$;

-- 이름 비교용 정규화: 괄호 메모 제거("(group student)") + 대문자 + 글자/숫자 외 제거 + 토큰 정렬("TANG WEI" = "WEI, TANG")
create or replace function app.lf_norm_name(p text)
returns text language sql immutable as $$
  select coalesce(array_to_string(array(
           select t from unnest(string_to_array(
             btrim(regexp_replace(upper(regexp_replace(coalesce(p,''), '\([^)]*\)', ' ', 'g')), '[^A-Z0-9가-힣ㄱ-ㅎ一-龥ぁ-んァ-ヶー]+', ' ', 'g')), ' ')) t
            where t <> '' order by t), ' '), '')
$$;

create or replace function app.local_fee_payment_add(
  p_idem text, p_sidx integer, p_name text, p_amount numeric, p_currency text,
  p_paid_at date, p_items jsonb default '[]'::jsonb, p_memo text default null,
  p_by text default null, p_source text default 'manual')
returns jsonb
language plpgsql security definer set search_path = app, public
as $$
declare v_rec app.local_fee_payments%rowtype; v_e text; v_k text; v_n text; v_found boolean;
begin
  if coalesce(p_idem,'') = '' then
    return jsonb_build_object('ok',false,'error','NO_IDEM','message','멱등키가 필요합니다.');
  end if;
  select * into v_rec from app.local_fee_payments where idem_key = p_idem;
  if found then
    return jsonb_build_object('ok',true,'replay',true,'id',v_rec.id,'s_idx',v_rec.s_idx,
      'student_name',v_rec.student_name,'message','이미 처리된 요청입니다.');
  end if;
  -- 명단 대조(자유 입력 이름 거부)
  select true, coalesce(e_name,''), coalesce(k_name,'') into v_found, v_e, v_k
    from app.v_student_info where s_idx = p_sidx limit 1;
  if not coalesce(v_found,false) then
    return jsonb_build_object('ok',false,'error','NOT_IN_ROSTER','message','명단에 없는 학생입니다(ID# '||coalesce(p_sidx::text,'-')||').');
  end if;
  v_n := app.lf_norm_name(p_name);
  if v_n = '' then
    return jsonb_build_object('ok',false,'error','NO_NAME','message','학생 이름이 필요합니다.');
  end if;
  if v_n <> app.lf_norm_name(v_e) and v_n <> app.lf_norm_name(v_k) then
    return jsonb_build_object('ok',false,'error','NAME_MISMATCH',
      'message','이름이 명단과 다릅니다: 입력 "'||left(p_name,60)||'" / 명단 "'||v_e||case when v_k<>'' then ' ('||v_k||')' else '' end||'"');
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then
    return jsonb_build_object('ok',false,'error','BAD_AMOUNT','message','금액은 0보다 커야 합니다.');
  end if;
  if coalesce(p_currency,'') not in ('PHP','USD','KRW','JPY','CNY') then
    return jsonb_build_object('ok',false,'error','BAD_CURRENCY','message','통화는 PHP·USD·KRW·JPY·CNY 중 하나입니다.');
  end if;
  if p_paid_at is null or p_paid_at > ((now() at time zone 'Asia/Manila')::date + 1) or p_paid_at < date '2015-01-01' then
    return jsonb_build_object('ok',false,'error','BAD_DATE','message','납부일이 올바르지 않습니다(미래 날짜 불가).');
  end if;
  begin
    insert into app.local_fee_payments(s_idx, student_name, amount, currency, paid_at, items, memo, created_by, idem_key, source)
    values (p_sidx, coalesce(nullif(v_e,''), v_k), round(p_amount,2), p_currency, p_paid_at,
            case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end,
            nullif(left(coalesce(p_memo,''),500),''), p_by, p_idem,
            case when p_source = 'csv' then 'csv' else 'manual' end)
    returning * into v_rec;
  exception when unique_violation then
    select * into v_rec from app.local_fee_payments where idem_key = p_idem;
    return jsonb_build_object('ok',true,'replay',true,'id',v_rec.id,'s_idx',v_rec.s_idx,
      'student_name',v_rec.student_name,'message','이미 처리된 요청입니다.');
  end;
  insert into app.admin_activity_log(username, kind, action, detail)
  values (p_by, 'create', 'local_fee_payment',
          jsonb_build_object('id',v_rec.id,'s_idx',p_sidx,'amount',v_rec.amount,'currency',v_rec.currency,
                             'paid_at',v_rec.paid_at,'items',v_rec.items,'source',v_rec.source));
  return jsonb_build_object('ok',true,'id',v_rec.id,'s_idx',v_rec.s_idx,'student_name',v_rec.student_name,
    'amount',v_rec.amount,'currency',v_rec.currency,'paid_at',v_rec.paid_at,'message','납부 기록이 저장되었습니다.');
end $$;

-- 취소(삭제 대신 voided). 이미 취소된 건은 그대로 성공 응답(멱등).
create or replace function app.local_fee_payment_void(p_id bigint, p_reason text default null, p_by text default null)
returns jsonb
language plpgsql security definer set search_path = app, public
as $$
declare v_rec app.local_fee_payments%rowtype;
begin
  select * into v_rec from app.local_fee_payments where id = p_id for update;
  if not found then
    return jsonb_build_object('ok',false,'error','NOT_FOUND','message','기록이 없습니다.');
  end if;
  if v_rec.voided then
    return jsonb_build_object('ok',true,'replay',true,'id',p_id,'message','이미 취소된 기록입니다.');
  end if;
  update app.local_fee_payments set voided = true, voided_by = p_by, voided_at = now(),
         void_reason = nullif(left(coalesce(p_reason,''),300),'') where id = p_id;
  insert into app.admin_activity_log(username, kind, action, detail)
  values (p_by, 'delete', 'local_fee_payment_void',
          jsonb_build_object('id',p_id,'s_idx',v_rec.s_idx,'amount',v_rec.amount,'currency',v_rec.currency,'reason',p_reason));
  return jsonb_build_object('ok',true,'id',p_id,'message','납부 기록을 취소했습니다.');
end $$;

revoke all on function app.local_fee_payment_add(text,integer,text,numeric,text,date,jsonb,text,text,text) from public, anon;
revoke all on function app.local_fee_payment_void(bigint,text,text) from public, anon;
grant execute on function app.local_fee_payment_add(text,integer,text,numeric,text,date,jsonb,text,text,text) to service_role;
grant execute on function app.local_fee_payment_void(bigint,text,text) to service_role;
