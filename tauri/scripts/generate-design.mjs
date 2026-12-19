// Presentation of the pinned report-web "보고서 생성" screen (views/reports/Generate.vue).
// Only the <template> and the <style scoped> block are replaced. The script block, the
// global date-picker styles, every binding, id and handler stay as the pinned source has them.
// Layout: report types on the left, period · lines · create on a rail that stays in view,
// so choosing a type never pushes the next input below the fold.
import { createHash } from 'node:crypto'

const PINNED = {
  template: 'c1d9a508ca636cae240c4d96424b0ca273b8fd7dd0e2357e658f1b24cd020b23',
  style: 'b70daa7cd9321ad200799f96f60212388ffe60267bb37de1fa38c4cce228ad74',
}
const sha = (text) => createHash('sha256').update(text).digest('hex')
function cut(code, from, to, name) {
  const start = code.indexOf(from)
  if (start < 0 || code.indexOf(from, start + 1) >= 0) throw Error('Pinned report generate mismatch: ' + name)
  const end = code.indexOf(to, start)
  if (end < 0) throw Error('Pinned report generate mismatch: ' + name)
  return [start, end + to.length]
}

const TEMPLATE = `<template>
    <div class="gen">
        <div class="gen-grid">
            <!-- ① 유형 — 묶음(행) × 주기(열) -->
            <section class="card mb-0 step step-type" aria-labelledby="step1">
                <header class="step-head">
                    <span class="step-no">1</span>
                    <h2 id="step1" class="step-title">어떤 보고서를 만들까요?</h2>
                </header>
                <div class="type-grid" role="radiogroup" aria-label="보고서 유형">
                    <template v-for="g in TYPE_GROUPS" :key="g.label">
                        <div class="type-group">{{ g.label }}</div>
                        <div
                            v-for="k in g.kinds"
                            :key="k"
                            class="choice-card type-card"
                            :class="{ selected: kind === k }"
                            role="radio"
                            :aria-checked="kind === k"
                            tabindex="0"
                            :title="EIS_REPORTS[k].desc"
                            @click="selectKind(k)"
                            @keydown.enter="selectKind(k)"
                            @keydown.space.prevent="selectKind(k)"
                        >
                            <div class="type-head">
                                <span class="stat-icon !w-8 !h-8" :class="kind === k ? 'bg-primary text-primary-contrast' : 'bg-surface-100 text-muted-color'"><i :class="EIS_REPORTS[k].icon"></i></span>
                                <span class="type-title">{{ EIS_REPORTS[k].title }}</span>
                                <i v-if="kind === k" class="pi pi-check-circle type-check" aria-hidden="true"></i>
                            </div>
                            <div class="type-desc">{{ EIS_REPORTS[k].desc }}</div>
                            <div class="type-meta">{{ cardMeta(k).join(' · ') }}</div>
                        </div>
                    </template>
                </div>
                <!-- 좁은 화면 전용 — 카드에서 줄인 설명을 선택한 유형에 대해서만 한 번 보여 준다 -->
                <p class="type-detail">
                    <span class="type-detail-desc">{{ spec.desc }}</span>
                    <span class="type-detail-meta">{{ cardMeta(kind).join(' · ') }}</span>
                </p>
            </section>

            <div class="gen-side card mb-0">
                <!-- ② 기간 · 라인 -->
                <section class="step step-period" aria-labelledby="step2">
                    <header class="step-head">
                        <span class="step-no">2</span>
                        <h2 id="step2" class="step-title">{{ spec.periodLabel }} 선택</h2>
                        <i class="pi pi-info-circle step-info" tabindex="0" v-tooltip.top="periodHelp" aria-label="기간 선택 안내"></i>
                    </header>
                    <Skeleton v-if="coverageLoading" height="2.5rem" />
                    <Message v-else-if="coverageError" severity="error" :closable="false">
                        {{ coverageError }}
                        <Button label="다시 시도" text size="small" class="ml-2" @click="loadCoverage" />
                    </Message>
                    <Message v-else-if="coverageEmpty" severity="warn" :closable="false">{{ isShift ? '고를 수 있는 작업일이 없습니다' : 'EIS 수집 데이터가 없습니다 — 사내망 EIS 수집 필요' }}</Message>
                    <div v-else class="flex flex-col gap-2">
                        <!-- 일일: 수집된 날만 (점) -->
                        <DatePicker
                            v-if="isDaily"
                            v-model="dayDate"
                            inputId="eis-period"
                            dateFormat="yy.mm.dd (D)"
                            :minDate="dailyCal.min"
                            :maxDate="dailyCal.max"
                            :disabledDates="dailyCal.disabled"
                            :manualInput="false"
                            showIcon
                            iconDisplay="input"
                            panelClass="eis-dp"
                            class="w-full"
                        >
                            <template #date="{ date }"
                                ><span class="dp-d" :class="dayCls(date)">{{ date.day }}</span></template
                            >
                        </DatePicker>
                        <!-- 주간: 수집일이 있는 주의 월요일만 · 선택한 주 7일 띠 · 수집일은 점 -->
                        <DatePicker
                            v-else-if="isWeekly"
                            v-model="weekDate"
                            inputId="eis-period"
                            dateFormat="yy.mm.dd (D)"
                            :minDate="weeklyCal.min"
                            :maxDate="weeklyCal.max"
                            :disabledDates="weeklyCal.disabled"
                            :manualInput="false"
                            showIcon
                            iconDisplay="input"
                            panelClass="eis-dp eis-dp-week"
                            class="w-full"
                        >
                            <template #date="{ date }"
                                ><span class="dp-d" :class="weekCls(date)">{{ date.day }}</span></template
                            >
                        </DatePicker>
                        <!-- 월간: 수집된 달만 -->
                        <DatePicker
                            v-else
                            v-model="monthDate"
                            inputId="eis-period"
                            view="month"
                            dateFormat="yy년 mm월"
                            :minDate="monthlyCal.min"
                            :maxDate="monthlyCal.max"
                            :manualInput="false"
                            :pt="monthPt"
                            showIcon
                            iconDisplay="input"
                            panelClass="eis-dp eis-dp-month"
                            class="w-full"
                            @show="onMonthShow"
                            @year-change="onYearChange"
                        />
                        <small v-if="isWeekly && selWeek" class="week-range">
                            <i class="pi pi-calendar"></i>{{ selWeek.label }} <span class="week-days" :class="{ partial: selWeek.days < 7 }">7일 중 {{ selWeek.days }}일 집계 가능</span>
                        </small>
                        <small v-if="isWeekly && selWeek && selWeek.days < 7" class="week-hint"> <i class="pi pi-info-circle"></i>집계 제외: {{ missingDays.join(' · ') }} </small>
                        <small v-if="!isDaily && !isWeekly && monthWarn" class="week-hint"><i class="pi pi-info-circle"></i>{{ monthWarn }}</small>
                    </div>
                    <!-- 라인 (다중) — 관리자 공정 품질 · 실무자 교대. 비우면 전체 라인 -->
                    <div v-if="isLine" class="line-pick">
                        <label for="line-pick" class="field-label">대상 라인 <span class="text-muted-color font-normal">(여러 개 선택 · 비우면 전체 라인)</span></label>
                        <MultiSelect
                            v-model="lines"
                            inputId="line-pick"
                            :options="lineOptions"
                            optionLabel="label"
                            optionValue="code"
                            :loading="linesLoading"
                            :maxSelectedLabels="4"
                            selectedItemsLabel="라인 {0}개"
                            display="chip"
                            filter
                            showClear
                            placeholder="전체 라인"
                            emptyMessage="고를 수 있는 라인이 없습니다"
                            emptyFilterMessage="일치하는 라인이 없습니다"
                            class="w-full"
                        >
                            <template #option="{ option }">
                                <span class="line-opt"
                                    >{{ option.label }}<span v-if="option.aiText" class="line-ai">{{ option.aiText }}</span></span
                                >
                            </template>
                        </MultiSelect>
                        <small v-if="linesError" class="week-hint">
                            <i class="pi pi-info-circle"></i>{{ linesError }}
                            <Button label="다시 시도" text size="small" class="!py-0" @click="loadLines" />
                        </small>
                        <small v-else class="text-muted-color">'AI' 표시 = 이상탐지가 감시하는 라인 — AI 경보 · SPC 구역이 채워집니다.</small>
                    </div>
                </section>

                <!-- ③ 만들기 — 선택 내용 표 + 기본 동작 버튼 하나 -->
                <section class="step step-run" aria-labelledby="step3">
                    <header class="step-head">
                        <span class="step-no">3</span>
                        <h2 id="step3" class="step-title">만들기</h2>
                    </header>
                    <div class="fmt-row" role="group" aria-label="출력 형식">
                        <span class="fmt-label">형식</span>
                        <div v-for="f in EIS_FORMATS" :key="f.value" class="flex items-center gap-2">
                            <Checkbox v-model="formats" :disabled="defaultsLoading" :inputId="'fmt-' + f.value" :value="f.value" />
                            <label :for="'fmt-' + f.value">{{ f.label }}</label>
                        </div>
                    </div>
                    <div class="summary">
                        <dl class="summary-main">
                            <div>
                                <dt>보고서</dt>
                                <dd><b>{{ spec.title }}</b></dd>
                            </div>
                            <div>
                                <dt>{{ spec.periodLabel }}</dt>
                                <dd>{{ periodText }}</dd>
                            </div>
                            <div v-if="isLine">
                                <dt>라인</dt>
                                <dd>{{ lineText }}</dd>
                            </div>
                            <div>
                                <dt>형식</dt>
                                <dd>{{ formatText }}</dd>
                            </div>
                        </dl>
                        <div class="summary-sub"><i class="pi pi-clock"></i>예상 {{ eta || '수 분' }} · 생성 중에는 다른 보고서를 시작할 수 없습니다</div>
                    </div>
                    <Message v-if="inflight" severity="warn" :closable="true" class="mb-3" @close="inflight = null">
                        이미 생성 중인 보고서가 있어 지금은 새로 만들 수 없습니다.
                        <router-link v-if="inflight.runId" :to="{ name: 'run', params: { id: inflight.runId } }" class="font-semibold underline ml-1">진행 중인 보고서 보기</router-link>
                        <span v-else class="ml-1">완료 후 다시 시도하세요.</span>
                    </Message>
                    <Button label="AI 보고서 생성" icon="pi pi-sparkles" size="large" class="w-full" :disabled="!canSubmit || defaultsLoading" :loading="submitting" @click="submit" />

                    <button type="button" class="adv-toggle" :aria-expanded="advanced" @click="advanced = !advanced">
                        <span>고급 옵션 <span class="text-muted-color font-normal">(AI 참고 지시 · 구성 변경)</span></span><i :class="advanced ? 'pi pi-chevron-up' : 'pi pi-chevron-down'"></i>
                    </button>
                    <div v-if="advanced" class="adv">
                        <div class="flex flex-col gap-2">
                            <label for="req" class="field-label">AI 참고 지시 <span class="text-muted-color font-normal">(선택)</span></label>
                            <Textarea id="req" v-model="requestText" rows="2" autoResize placeholder="예: 3공장 설비 고장 위주로 살펴봐 줘" />
                        </div>
                    </div>
                </section>
            </div>

            <!-- 고급 옵션 · 구성 변경 — 넓은 쪽에 펼친다 -->
            <section v-if="advanced" class="card mb-0 gen-layout" aria-label="구성 변경">
                <div class="flex flex-col gap-3">
                    <div class="flex items-center justify-between gap-3">
                        <div class="layout-title">구성 변경 <span class="text-muted-color font-normal">(구역 · 차트 형식 · AI 분석 켜고 끄기)</span></div>
                        <Button v-if="layoutEditable" label="기본 구성" icon="pi pi-replay" text size="small" :disabled="layoutIsDefault" title="지금 PDF 와 같은 기본 구성으로 되돌리기" @click="resetLayout" />
                    </div>
                    <div v-if="layoutLoading" class="flex flex-col gap-2">
                        <Skeleton v-for="i in 5" :key="i" height="3rem" borderRadius="14px" />
                    </div>
                    <template v-else-if="layoutSpec && layoutState">
                        <Message v-if="layoutError" severity="warn" :closable="false">
                            {{ layoutError }}
                            <Button label="다시 시도" text size="small" class="ml-2" @click="loadLayout" />
                        </Message>
                        <Message v-else-if="!layoutEditable" severity="secondary" :closable="false">구성 변경은 report-service 업데이트 후 쓸 수 있습니다 — 지금은 기본 구성으로 만듭니다.</Message>
                        <div class="secs">
                            <EisSectionCard
                                v-for="key in layoutState.order"
                                :key="key"
                                :section="sectionOf(key)"
                                :state="layoutState.sections[key]"
                                :editable="layoutEditable"
                                :kpis="layoutSpec.kpis"
                                :kpisHidden="layoutState.kpisHidden"
                                @update="(st) => onSectionUpdate(key, st)"
                                @update:kpisHidden="onKpisHidden"
                            />
                        </div>
                        <small v-if="layoutSpec" class="text-muted-color t-num">섹션 {{ stats.sections }} · AI 분석 {{ stats.ai }} · 차트 예시는 샘플 데이터</small>
                    </template>
                </div>
            </section>
        </div>
    </div>
</template>`

const STYLE = `<style scoped>
/* 보고서 생성 — 왼쪽 유형(묶음 × 주기), 오른쪽 기간 · 라인 · 만들기 레일 */
.gen {
    container: gen / inline-size;
    max-width: 92rem;
    margin: 0 auto;
    color: var(--text-color);
    word-break: keep-all;
    overflow-wrap: anywhere;
}
.gen-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'type' 'side' 'layout';
    gap: 14px;
    align-items: start;
}
.step-type {
    grid-area: type;
    container: gentype / inline-size;
}
.gen-side {
    grid-area: side;
}
.gen-layout {
    grid-area: layout;
}
.gen .card {
    padding: 22px 24px 24px;
    border: 1px solid var(--surface-border);
    border-radius: 14px;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

/* 단계 머리 */
.step-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 26px;
    margin-bottom: 16px;
}
.step-no {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    flex: none;
    border-radius: 50%;
    background: var(--surface-100);
    color: var(--text-color-secondary);
    font-size: 12px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}
.step-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.35;
    letter-spacing: -0.01em;
}
.step-type .step-title {
    font-size: 19px;
}
.step-info {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin-left: -4px;
    border-radius: 50%;
    color: var(--text-color-secondary);
    cursor: help;
    font-size: 14px;
}
.step-info:focus-visible,
.type-card:focus-visible,
.adv-toggle:focus-visible {
    outline: 2px solid var(--primary-color);
    outline-offset: 2px;
}

/* 보고서 유형 — 묶음 제목은 전체 폭, 카드는 주기(일 · 주 · 월) 순서 */
.type-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
}
.type-group {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 12px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-color-secondary);
}
.type-group::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--surface-border);
}
.type-group:first-child {
    margin-top: 0;
}
.type-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 12px 14px 13px;
    border-radius: 12px;
    background: var(--surface-card);
}
.type-card.selected {
    box-shadow: 0 0 0 1px var(--primary-color);
}
.type-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}
.type-head .stat-icon {
    flex: none;
    border-radius: 9px;
    font-size: 14px;
}
.type-title {
    min-width: 0;
    font-size: 14.5px;
    font-weight: 600;
    line-height: 1.35;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
}
.type-check {
    margin-left: auto;
    flex: none;
    color: var(--primary-color);
}
.type-desc {
    font-size: 13px;
    line-height: 1.5;
    color: var(--text-color-secondary);
}
.type-card.selected .type-desc {
    color: var(--text-color);
}
.type-meta {
    margin-top: auto;
    padding-top: 2px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-color-secondary);
    font-variant-numeric: tabular-nums;
}
.type-detail {
    display: none;
}
@container gentype (min-width: 440px) {
    .type-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
/* 세 칸 = 묶음(행) × 주기(일 · 주 · 월). 칸이 좁은 동안은 아이콘 아래에 제목을 둔다 */
@container gentype (min-width: 600px) {
    .type-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
    }
    .type-head {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        row-gap: 9px;
    }
    .type-title {
        grid-column: 1 / -1;
        grid-row: 2;
    }
    .type-check {
        grid-column: 3;
        grid-row: 1;
    }
}
@container gentype (min-width: 840px) {
    .type-head {
        display: flex;
    }
}

/* 오른쪽 레일 */
.gen-side {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
}
.gen-side .step + .step {
    margin-top: 20px;
    padding-top: 20px;
    border-top: 1px solid var(--surface-border);
}
.field-label {
    font-size: 13px;
    font-weight: 600;
}
.line-pick {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 14px;
}
.line-pick small {
    font-size: 12px;
    line-height: 1.5;
}
.line-opt {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
}
.line-ai {
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--surface-100);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-color-secondary);
}
.week-days {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--text-color-secondary);
}
.week-days.partial {
    color: var(--tone-warn);
}
.week-range {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.375rem;
    font-size: 12.5px;
    color: var(--text-color);
    font-weight: 600;
}
.week-range .pi {
    font-size: 11px;
    color: var(--text-color-secondary);
}
.week-hint {
    display: flex;
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 0.375rem;
    font-size: 12px;
    color: #92400e;
    line-height: 1.5;
}
.week-hint .pi {
    margin-top: 0.2rem;
    font-size: 11px;
}

/* 선택 내용 — 한 줄에 한 항목 */
.summary {
    margin-bottom: 14px;
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    background: var(--surface-50, var(--surface-ground));
    overflow: hidden;
}
.summary-main {
    margin: 0;
    padding: 4px 14px;
    font-size: 13.5px;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
}
.summary-main > div {
    display: grid;
    grid-template-columns: 4.5rem minmax(0, 1fr);
    gap: 10px;
    padding: 8px 0;
}
.summary-main > div + div {
    border-top: 1px solid var(--surface-border);
}
.summary-main dt {
    font-size: 12.5px;
    color: var(--text-color-secondary);
}
.summary-main dd {
    margin: 0;
    font-weight: 600;
    overflow-wrap: anywhere;
}
.summary-main b {
    font-weight: 700;
    letter-spacing: -0.01em;
}
.summary-sub {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 9px 14px 10px;
    border-top: 1px solid var(--surface-border);
    background: var(--surface-card);
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-color-secondary);
}
.summary-sub .pi {
    margin-top: 2px;
    font-size: 12px;
}
.fmt-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 18px;
    margin-bottom: 14px;
    font-size: 13.5px;
}
.fmt-label {
    min-width: 2.5rem;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-color-secondary);
}
.adv-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: 36px;
    margin-top: 10px;
    padding: 6px 8px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--text-color);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
}
.adv-toggle:hover {
    background: var(--surface-hover);
}
.adv-toggle .pi {
    flex: none;
    font-size: 11px;
    color: var(--text-color-secondary);
}
.adv {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    margin-top: 10px;
}

/* 구성 변경 */
.layout-title {
    font-size: 15px;
    font-weight: 700;
}
.layout-title span {
    font-size: 13px;
}
.secs {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

/* 좁을 때(한 열) — 유형 카드를 줄여 다음 입력이 바로 보이게. 설명 전문은 선택한 카드와 title 에 남는다 */
@container gen (max-width: 739.98px) {
    .gen .card {
        padding: 16px 16px 18px;
    }
    .step-head {
        margin-bottom: 12px;
    }
    .step-type .step-title {
        font-size: 17px;
    }
    .type-grid {
        gap: 6px;
    }
    .type-group {
        margin-top: 6px;
    }
    .type-card {
        justify-content: center;
        padding: 9px 11px;
    }
    .type-head {
        display: flex;
        gap: 9px;
    }
    .type-head .stat-icon {
        width: 28px !important;
        height: 28px !important;
        font-size: 13px;
    }
    .type-title {
        font-size: 13.5px;
    }
    .type-desc,
    .type-meta {
        display: none;
    }
    .type-detail {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 12px 0 0;
        padding: 9px 12px;
        border-radius: 10px;
        background: var(--surface-50, var(--surface-ground));
        line-height: 1.5;
    }
    .type-detail-desc {
        font-size: 13px;
        color: var(--text-color);
    }
    .type-detail-meta {
        font-size: 12px;
        color: var(--text-color-secondary);
        font-variant-numeric: tabular-nums;
    }
    @container gentype (min-width: 300px) {
        .type-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }
    }
    @container gentype (min-width: 480px) {
        .type-grid {
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 6px;
        }
    }
}
/* 한 열이지만 폭이 남으면 기간과 만들기를 나란히 */
@container gen (min-width: 560px) and (max-width: 739.98px) {
    .gen-side {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        column-gap: 24px;
    }
    .gen-side .step + .step {
        margin-top: 0;
        padding-top: 0;
        padding-left: 24px;
        border-top: 0;
        border-left: 1px solid var(--surface-border);
    }
}
/* 두 열 — 레일은 유형을 훑는 동안 화면에 남는다 */
@container gen (min-width: 740px) {
    .gen-grid {
        grid-template-columns: minmax(0, 1fr) minmax(300px, 340px);
        grid-template-areas: 'type side' 'layout side';
        gap: 16px;
    }
    .gen-side {
        align-self: start;
    }
}
@container gen (min-width: 1020px) {
    .gen-grid {
        grid-template-columns: minmax(0, 1fr) 372px;
        gap: 20px;
    }
}
@media (min-height: 700px) {
    @container gen (min-width: 740px) {
        .gen-side {
            position: sticky;
            top: 16px;
        }
    }
}
</style>`

/** @param {string} code Pinned Generate.vue source with LF line endings. */
export function styleGenerate(code) {
  if (typeof code !== 'string' || code.includes('\r')) throw Error('Pinned report generate mismatch: LF source expected')
  const [templateStart, templateEnd] = cut(code, '<template>\n    <div class="gen">', '\n</template>\n', 'template')
  const [styleStart, styleEnd] = cut(code, '<style scoped>\n', '\n</style>\n', 'scoped style')
  if (templateEnd > styleStart) throw Error('Pinned report generate mismatch: block order')
  // templateEnd/styleEnd include the trailing newline; keep it outside the replaced text.
  const template = code.slice(templateStart, templateEnd - 1)
  const style = code.slice(styleStart, styleEnd - 1)
  if (sha(template) !== PINNED.template) throw Error('Pinned report generate mismatch: template changed')
  if (sha(style) !== PINNED.style) throw Error('Pinned report generate mismatch: scoped style changed')
  return code.slice(0, templateStart) + TEMPLATE + code.slice(templateEnd - 1, styleStart) + STYLE + code.slice(styleEnd - 1)
}
