-- 2026-12-22 방막기 용도 인원(2인실용/3인실용) — 감사보고서 5.1
--  · app.room_blocks 에 추가형 컬럼만 더한다(기존 함수·제약 변경 없음, legacy.* 미접촉).
--  · 저장/수정은 /api/blocks (op:'block' 의 use_per, op:'use') 가 직접 UPDATE 한다.
--  · 표시: 배치도 방막기 칸 'BLOCK 2P' / 'BLOCK 3P'.
alter table app.room_blocks add column if not exists use_per smallint;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'app.room_blocks'::regclass and conname = 'room_blocks_use_per_ck') then
    alter table app.room_blocks
      add constraint room_blocks_use_per_ck check (use_per is null or use_per between 1 and 9);
  end if;
end $$;

comment on column app.room_blocks.use_per is
  '방막기 용도 인원(2=2인실용, 3=3인실용). null=지정 없음. 배치도에 BLOCK nP 로 표시';
