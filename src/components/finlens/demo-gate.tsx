"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { admitDemoSession, errorText } from "@/client/finlens-api";
import { clearDemoSaved, type DemoSaveScope } from "@/client/saved-strategies";
import { demoDataNotice } from "@/contracts/demo-label";
import { Notice, Shell } from "./ui";
import styles from "./finlens.module.css";

const DemoContext = createContext<DemoSaveScope | undefined>(undefined);

export function useDemoScope() {
  return useContext(DemoContext);
}

export function DemoGate({ page, open, session, modelReady, children }: {
  page: "workbench" | "saved"; open: boolean; session?: DemoSaveScope; modelReady?: boolean; children?: ReactNode;
}) {
  const [expired, setExpired] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const code = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!session) { clearDemoSaved(); return; }
    const check = () => {
      if (Date.now() < session.expiresAt) return;
      clearDemoSaved(session);
      setExpired(true);
    };
    const timer = setTimeout(check, Math.max(0, session.expiresAt - Date.now()));
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [session]);

  if (session && !expired) return <DemoContext.Provider value={session}>
    <div className={styles.demoBanner}>{demoDataNotice}。请勿输入个人敏感信息。
      {page === "workbench" && modelReady === false && <strong> AI 服务尚未配置，可手动编辑条件。</strong>}
    </div>
    {children}
  </DemoContext.Provider>;

  return <Shell page={page} fixture={false}>
    <section className={styles.panel}>
      <div className={styles.panelHead}><h1>评审访问</h1></div>
      <div className={styles.panelBody}>
        <Notice tone="warning">{demoDataNotice}。请勿输入个人敏感信息。</Notice>
        {expired && <Notice>演示会话已结束。可在演示开放期间重新准入。</Notice>}
        {!open ? <Notice>演示入口尚未开放或已结束。</Notice> : <form method="post" onSubmit={async (event) => {
          event.preventDefault();
          if (!code.current || requesting) return;
          const value = code.current.value.trim();
          code.current.value = "";
          setRequesting(true);
          setError("");
          try {
            await admitDemoSession(value);
            window.location.reload();
          } catch (caught) {
            setError(errorText(caught));
            setRequesting(false);
            code.current?.focus();
          }
        }}>
          <div className={styles.actions}>
            <label htmlFor="demo-code">评审访问码</label>
            <input ref={code} id="demo-code" type="password" autoComplete="off" maxLength={128} required />
            <button className={styles.primary} disabled={requesting}>{requesting ? "校验中…" : "进入演示"}</button>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </form>}
      </div>
    </section>
  </Shell>;
}
