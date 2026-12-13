import { useState } from "react";
import type { Workbench } from "@/client/use-workbench";
import { displayValue, issueLabel, metricShort, operator } from "./labels";
import { Notice } from "./ui";
import styles from "./finlens.module.css";

const examples = [
  "找经营改善、估值合理、走势相对稳定的汽车公司",
  "汽车样本中正 PE TTM 不超过 20 倍，累计营收同比大于 0%",
  "汽车样本中 60 日最大回撤低于 15%",
];

export function IntentPanel({ work }: { work: Workbench }) {
  const proposal = work.proposal;
  const question = proposal?.clarification;
  const [answer, setAnswer] = useState<{ questionId: string; value: string }>();
  const answerText = question && answer?.questionId === question.id ? answer.value : "";
  const asking = work.intentStatus.status === "loading";
  return <section className={styles.panel} aria-labelledby="intent-title">
    <div className={styles.panelHead}>
      <div><h2 id="intent-title">自然语言意图</h2><p>描述你想验证的筛选偏好，修改并确认提议的条件后即可执行。</p></div>
      <span className={styles.context}>{work.universe?.label ?? "等待样本目录"}</span>
    </div>
    <div className={styles.panelBody}>
      <form onSubmit={(event) => { event.preventDefault(); void work.ask(); }} className={styles.intentForm}>
        <label className={styles.srOnly} htmlFor="research-intent">选股意图</label>
        <textarea id="research-intent" rows={2} maxLength={2000} value={work.text} disabled={work.busy}
          placeholder="例如：找营收同比增长、正 PE TTM 不超过 20 倍的汽车公司"
          onChange={(event) => work.updateText(event.target.value)} />
        <div className={styles.actions}>
          <button className={styles.primary} disabled={work.busy || asking || !work.text.trim() || !work.universe}>
            {asking ? "AI 请求中…" : work.intentStatus.status === "error" && !question ? "重试解析" : "解析意图"}
          </button>
          <button type="button" disabled={work.busy || !work.draft} onClick={() => work.manual()}>手动编辑</button>
          {work.draft &&
            <button type="button" disabled={work.busy} onClick={work.startNewWorkspace}>开启新工作台</button>}
        </div>
      </form>
      <div className={styles.examples}>
        <span>示例问句</span>
        {examples.map((example, index) => <button type="button" key={example} title={example} disabled={work.busy}
          onClick={() => work.updateText(example)}>{["经营 · 估值 · 稳定", "营收与 PE", "60 日回撤"][index]}</button>)}
      </div>
      {asking && <p role="status">{question ? "正在提交补充并等待模型返回。" : "正在请求 AI 提议，可继续修改输入。"}</p>}
      {work.intentStatus.status === "error" && <Notice tone="error">AI 解析未完成。{work.intentStatus.message} 可重试或手动编辑。</Notice>}
      {proposal && <div className={styles.proposal}>
        <div className={styles.inline}><h3>AI 提议</h3><span className={styles.context}>{proposal.origin === "fixture" ? "Fixture · 模拟模型响应" : "实时模型响应"}</span></div>
        <blockquote>{proposal.originalText}</blockquote>
        <ul className={styles.fragmentList}>
          {proposal.fragments.map((fragment) => {
            const rows = proposal.draft?.conditions.filter((row) => row.fragmentId === fragment.id) ?? [];
            return <li key={fragment.id}><strong>「{fragment.text}」</strong>
              <span>{rows.length ? rows.map((row) =>
                metricShort[row.metricId] + " " + (row.op ? operator[row.op] : "") + " " +
                (row.threshold === null ? "待补阈值" : displayValue(row.threshold, row.unit))).join("；")
                : fragment.candidates.map((id) => metricShort[id]).join(" / ") || "待处理"}
              {fragment.issueCode && <> · {issueLabel[fragment.issueCode] ?? "待核对"}</>}</span>
            </li>;
          })}
        </ul>
        {question ? <div className={styles.clarification}>
          <h4>关键澄清</h4>
          <p>{question.question}</p>
          <div className={styles.actions}>
            {question.options.map((option) => <button type="button" key={option.id} disabled={asking || work.busy}
              onClick={() => void work.ask({ optionId: option.id })}>{option.label}</button>)}
          </div>
          {question.allowText && <form className={styles.inline} onSubmit={(event) => {
            event.preventDefault();
            if (answerText.trim()) void work.ask({ text: answerText });
          }}>
            <label className={styles.srOnly} htmlFor="intent-answer">补充说明</label>
            <input id="intent-answer" placeholder="补充说明" maxLength={500} value={answerText} disabled={asking || work.busy}
              onChange={(event) => setAnswer({ questionId: question.id, value: event.target.value })} />
            <button disabled={asking || work.busy || !answerText.trim()}>提交回答</button>
          </form>}
        </div> : proposal.draft && <button type="button" className={styles.primary} disabled={work.busy} onClick={work.acceptProposal}>
          {work.draft?.strategy.conditions.length ? "接受提议并替换草稿" : "接受提议"}
        </button>}
        {proposal.state === "unsupported" && <p>可以修改原句，或在手动编辑中明确舍弃无法执行的原词。</p>}
      </div>}
    </div>
  </section>;
}
