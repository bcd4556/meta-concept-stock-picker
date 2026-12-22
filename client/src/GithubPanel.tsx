import { useState } from "react";
import { README_MD } from "./githubReadme";
import desktopShot from "./assets/dashboard-desktop.svg";
import mobileShot from "./assets/dashboard-mobile.svg";

const REPO_NAME = "a-share-quant-picker";
const REPO_DESC =
  "参考当天财经新闻预测明日机构炒作概念，按相关性/估值/盈利质量/成长性/交易盘面量化打分的 A股选股仪表盘";
const REPO_TOPICS = "a-share, quant, stock-picker, react, typescript, tailwindcss";
const PUSH_COMMANDS = [
  "git init",
  "git add .",
  'git commit -m "feat: A股量化选股仪表盘（新闻预测概念 + 五维打分）"',
  "git branch -M main",
  `git remote add origin https://github.com/bcd4556/${REPO_NAME}.git`,
  "git push -u origin main",
].join("\n");
const REPO_URL = "https://github.com/bcd4556/a-share-quant-picker";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/markdown;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function CopyButton({
  label,
  text,
  primary,
}: {
  label: string;
  text: string;
  primary?: boolean;
}) {
  const [state, setState] = useState<"idle" | "done" | "fail">("idle");
  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(text);
        setState(ok ? "done" : "fail");
        window.setTimeout(() => setState("idle"), 2000);
      }}
      className={
        primary
          ? "rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]"
          : "rounded-lg bg-[var(--surface2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
      }
    >
      {state === "done" ? "已复制 ✓" : state === "fail" ? "复制失败，请长按文本手动复制" : label}
    </button>
  );
}

const card =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4";

export function GithubPanel() {
  const [showReadme, setShowReadme] = useState(false);
  return (
    <div className="space-y-4 pt-4">
      <section className={card} aria-label="上传状态">
        <h2 className="text-lg font-semibold">已发布到 GitHub ✓</h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          完整源代码、中文 README 和界面截图已推送到公开仓库{" "}
          <span className="num">bcd4556/a-share-quant-picker</span> 的 main 分支。
          点下方按钮打开仓库即可查看；简介与 Topics 可在仓库 About 里按下面推荐内容添加。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-9 items-center rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]"
          >
            打开 GitHub 仓库
          </a>
          <CopyButton label="复制仓库链接" text={REPO_URL} />
          <CopyButton label="复制上传命令" text={PUSH_COMMANDS} />
        </div>
        <p className="num mt-3 break-all text-sm text-[var(--dim)]">{REPO_URL}</p>
      </section>

      <section className={card} aria-label="推荐仓库信息">
        <h2 className="text-base font-semibold">推荐仓库信息</h2>
        <dl className="mt-3 space-y-3 text-sm">
          <div>
            <dt className="text-[var(--dim)]">仓库名</dt>
            <dd className="num mt-0.5 break-all">{REPO_NAME}</dd>
          </div>
          <div>
            <dt className="text-[var(--dim)]">简介（About）</dt>
            <dd className="mt-0.5 leading-relaxed">{REPO_DESC}</dd>
          </div>
          <div>
            <dt className="text-[var(--dim)]">Topics</dt>
            <dd className="num mt-0.5 break-all">{REPO_TOPICS}</dd>
          </div>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <CopyButton label="复制仓库名" text={REPO_NAME} />
          <CopyButton label="复制简介" text={REPO_DESC} />
          <CopyButton label="复制 Topics" text={REPO_TOPICS} />
        </div>
      </section>

      <section className={card} aria-label="界面截图">
        <h2 className="text-base font-semibold">README 配图（真实界面截图）</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          2026-12-22 晚间真实运行结果，README 里引用路径为
          <span className="num"> docs/images/dashboard-desktop.svg </span>与
          <span className="num"> docs/images/dashboard-mobile.svg</span>。
        </p>
        <img
          src={desktopShot}
          alt="桌面端界面：指数条、今日盘面与明日概念预测榜"
          className="mt-3 w-full rounded-lg border border-[var(--border)]"
        />
        <img
          src={mobileShot}
          alt="手机端界面：明日概念预测卡片"
          className="mx-auto mt-3 w-full max-w-[360px] rounded-lg border border-[var(--border)]"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={desktopShot}
            download="dashboard-desktop.svg"
            className="inline-flex min-h-9 items-center rounded-lg bg-[var(--surface2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
          >
            下载桌面截图
          </a>
          <a
            href={mobileShot}
            download="dashboard-mobile.svg"
            className="inline-flex min-h-9 items-center rounded-lg bg-[var(--surface2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
          >
            下载手机截图
          </a>
        </div>
      </section>

      <section className={card} aria-label="中文说明 README">
        <h2 className="text-base font-semibold">中文说明（README.md）</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          完整内容包含：项目简介、功能特点、工作原理流程图、打分体系、数据来源、
          界面说明、项目结构、本地开发、移植到普通环境、使用方法、上传步骤、
          风险提示与免责声明、常见问题、许可证说明，并配上方两张截图。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <CopyButton label="复制 README 全文" text={README_MD} primary />
          <button
            type="button"
            onClick={() => downloadText("README.md", README_MD)}
            className="rounded-lg bg-[var(--surface2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
          >
            下载 README.md
          </button>
          <button
            type="button"
            aria-expanded={showReadme}
            onClick={() => setShowReadme(!showReadme)}
            className="rounded-lg bg-[var(--surface2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
          >
            {showReadme ? "收起全文预览" : "预览全文"}
          </button>
        </div>
        {showReadme && (
          <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--surface2)] p-3 text-xs leading-relaxed text-[var(--text)]">
            {README_MD}
          </pre>
        )}
      </section>

      <section className={card} aria-label="仓库文件清单">
        <h2 className="text-base font-semibold">仓库文件清单</h2>
        <pre className="num mt-2 overflow-x-auto whitespace-pre text-xs leading-relaxed text-[var(--dim)]">{`README.md                  中文说明（配截图）
.gitignore                 排除数据库/构建产物
docs/images/               桌面 + 手机界面截图
client/src/App.tsx         主界面
client/src/GithubPanel.tsx 本发布包页
server/src/actions.ts      选股流水线与打分
server/src/schema.ts       数据库表结构
drizzle/                   数据库迁移
package.json               依赖与脚本`}</pre>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          不上传：<span className="num">app.db</span>（本地选股快照）、
          <span className="num">node_modules/</span>、构建产物与审计目录，
          已写入 <span className="num">.gitignore</span>。
        </p>
      </section>
    </div>
  );
}
