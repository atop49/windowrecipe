import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  Eye,
  FileText,
  HardDrive,
  Lock,
  Network,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';

const SECTIONS = [
  { id: 'principles', label: '一、核心原则' },
  { id: 'data', label: '二、数据与存储' },
  { id: 'permissions', label: '三、权限与采集' },
  { id: 'ai', label: '四、AI 与网络传输' },
  { id: 'human', label: '五、人工决定与可逆性' },
  { id: 'limits', label: '六、已知边界' },
  { id: 'doc', label: '七、与文档同步' },
] as const;

const AI_FLOWS = [
  {
    scene: '生成 AI 初稿',
    sends:
      '教程标题/简介、步骤标题/描述、动作类型、点击目标与控件标签、输入摘要（默认已脱敏）；开启“发送窗口标题”时附窗口标题。',
    notSends: '不发送截图（除非下文“视觉”场景单独获得同意）、原始按键序列、API Key 或其他教程。',
    trigger: '配置并启用 AI 后，录制结束（自动初稿开关开启）或点击“生成 AI 初稿”。',
  },
  {
    scene: 'AI 帮检查（文字部分）',
    sends: '教程标题/简介、本次检查范围内步骤的标题/描述、动作摘要；是否含窗口标题遵循设置开关。',
    notSends: '不发送截图与图标注（除非下一步的视觉核对被单独同意）；不修改任何内容。',
    trigger: '点击“AI 帮检查”后。',
  },
  {
    scene: 'AI 帮检查（视觉部分）',
    sends:
      '在设置中“启用视觉模型”并配置后，每次检查仍需逐次勾选同意：发送当前范围每步的烘焙截图（标注与马赛克已画入 PNG，默认操作后帧）及该步文字。',
    notSends: '未启用视觉模型或未勾选同意时绝不发送截图；图文一致性会明确标记为“未检查”，AI 不猜测截图内容。',
    trigger: '设置中启用 + 每次“AI 帮检查”勾选同意。',
  },
  {
    scene: 'AI 整理建议',
    sends: '教程标题/简介、各步骤标题/描述与动作摘要，用于提出合并/拆分/补全建议（不发送截图与图标注）。',
    notSends: '不自动改动教程；每条建议需你确认后才应用。',
    trigger: '点击“AI 整理建议”后。',
  },
  {
    scene: 'AI 深度成稿',
    sends:
      '整篇或所选步骤的上下文、动作摘要与当前文字；在设置中启用视觉模型并每次勾选同意后，另发送本次范围每步第一张结果截图的烘焙图（最多 8 步，已包含标注与马赛克，不含操作前帧）。',
    notSends: '未启用视觉模型或未勾选同意时只发送文字、不发送截图；只生成建议，不自动修改教程。',
    trigger: '点击“AI 深度成稿”并生成建议；应用时由你逐条确认。',
  },
  {
    scene: '连接测试',
    sends: '文字模型测试只发一条握手消息；视觉模型测试只发一张 1×1 测试图，不包含任何教程内容。',
    notSends: '不发送教程正文、截图或本地文件路径。',
    trigger: '点击“测试连接”/“测试视觉连接”。',
  },
] as const;

export function SecurityPage(): ReactNode {
  return (
    <div className="security-page" data-testid="security-page">
      <section className="hero hero-compact">
        <div className="hero-main">
          <div className="hero-eyebrow">
            <ShieldCheck size={15} aria-hidden="true" />
            权限与安全说明
          </div>
          <h2>本地优先，最小权限，人工决定</h2>
          <p>
            WindowRecipe 把截图与教程保存在这台电脑上。它只在你发起录制时采集输入、只在你配置并触发 AI
            时联网，也只在你逐条确认后才让 AI 建议生效。本页与仓库内
            <span className="mono">docs/security-privacy.md</span> 保持同一口径。
          </p>
        </div>
      </section>

      <nav className="security-toc" aria-label="安全与隐私说明目录">
        {SECTIONS.map((section) => (
          <button
            key={section.id}
            type="button"
            className="security-toc-btn"
            onClick={() =>
              document.getElementById(section.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
          >
            {section.label}
          </button>
        ))}
      </nav>

      <div className="security-grid">
        <section id="principles" className="card security-card">
          <header className="security-head">
            <span className="overview-card-icon icon-navy">
              <UserCheck size={18} aria-hidden="true" />
            </span>
            <h3>一、核心原则</h3>
          </header>
          <ul className="security-list">
            <li>
              <strong>本地优先。</strong>没有账号体系、云同步、遥测、自动更新检查或广告；教程、步骤、截图、AI
              运行记录与导出成品默认只存在本机。
            </li>
            <li>
              <strong>最小权限。</strong>
              全局键鼠钩子只在录制期间启用；屏幕截图、窗口标题与控件名称只用于构建教程步骤。
            </li>
            <li>
              <strong>人工决定。</strong>AI 批量初稿只写“仍是草稿、未人工修改的纯文本步骤”；AI 检查只读；AI
              整理只给建议，逐条确认且快照版本一致才生效；导出前必须经确定性预检。
            </li>
            <li>
              <strong>默认不传截图。</strong>只有在你明确开启视觉模型、配置专用视觉模型，并在某次“AI
              帮检查”或“AI 深度成稿”里勾选同意发送截图后，才会发送该次范围的烘焙截图；否则 AI
              图文比对/截图观察不会运行。
            </li>
          </ul>
        </section>

        <section id="data" className="card security-card security-card-wide">
          <header className="security-head">
            <span className="overview-card-icon icon-blue">
              <HardDrive size={18} aria-hidden="true" />
            </span>
            <h3>二、数据与存储</h3>
          </header>
          <div className="security-table-wrap">
            <table className="security-table">
              <thead>
                <tr>
                  <th>数据</th>
                  <th>位置（默认）</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>教程、步骤、设置、AI 运行记录</td>
                  <td className="mono">%APPDATA%\windowrecipe\windowrecipe.db</td>
                  <td>本地 SQLite（WAL 模式）；截图只存相对路径与宽高，不存图片字节。</td>
                </tr>
                <tr>
                  <td>截图与烘焙图片</td>
                  <td className="mono">%APPDATA%\windowrecipe\assets\</td>
                  <td>
                    原始截图与操作前帧保存在 assets 下；导出时生成的烘焙 PNG 存放在
                    assets/baked，下一次导出前清理。
                  </td>
                </tr>
                <tr>
                  <td>导出成品</td>
                  <td className="mono">%APPDATA%\windowrecipe\exports\</td>
                  <td>
                    PDF、HTML、Markdown 与 Markdown 资源目录；不随教程删除而删除，可在“导出记录”中定位。
                  </td>
                </tr>
                <tr>
                  <td>日志</td>
                  <td className="mono">%APPDATA%\windowrecipe\logs\</td>
                  <td>仅记录运行诊断信息，不记录 API Key、原始提示词、用户正文或截图内容。</td>
                </tr>
                <tr>
                  <td>API Key</td>
                  <td>主进程设置存储（加密字段）</td>
                  <td>
                    使用操作系统安全存储（Windows DPAPI / Electron
                    safeStorage）加密；界面只回传“是否已保存”，不回显明文。
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="security-note">
            以上位置为默认用户数据目录；自动化测试可通过环境变量使用独立数据目录。除 API Key
            外，数据库与截图文件本身未加密，请依赖 Windows 账户与磁盘加密保护本机。
          </p>
        </section>

        <section id="permissions" className="card security-card">
          <header className="security-head">
            <span className="overview-card-icon icon-amber">
              <Eye size={18} aria-hidden="true" />
            </span>
            <h3>三、权限与采集范围</h3>
          </header>
          <ul className="security-list">
            <li>
              <strong>全局键鼠钩子（uiohook）：</strong>
              只在录制开始后接收鼠标按下/抬起、滚轮、键盘按下事件；悬停与鼠标移动不生成步骤；“精简模式”只保留点击、输入段与快捷键。
            </li>
            <li>
              <strong>屏幕截图：</strong>由随应用分发的本地 UI 助手截取整屏画面（优先
              GDI，失败回退桌面截图）。录制时主窗口隐藏，悬浮胶囊不进入截图。
            </li>
            <li>
              <strong>窗口与控件信息：</strong>本地 UI
              自动化读取前台窗口标题、进程名、控件名称/类型与可访问文本；这是为了生成中文步骤描述。读取失败时只记录动作与窗口，不编造控件文字。
            </li>
            <li>
              <strong>敏感输入：</strong>密码框不保存明文并触发自动遮挡；没有本地 OCR
              自动识别。截图里的账号、路径、文档名等需要你在编辑器中用马赛克打码并做敏感自查。
            </li>
            <li>
              <strong>文件访问：</strong>
              只读写应用数据目录、你通过对话框选择的替换截图文件，以及“定位文件”时调用系统文件管理器。不扫描其他目录。
            </li>
            <li>
              <strong>未请求的权限：</strong>
              不访问摄像头、麦克风、剪贴板历史与浏览器数据；不安装系统级服务，不请求驻留管理员权限。
            </li>
          </ul>
        </section>

        <section id="ai" className="card security-card security-card-wide">
          <header className="security-head">
            <span className="overview-card-icon icon-blue">
              <Network size={18} aria-hidden="true" />
            </span>
            <h3>四、AI 与网络传输</h3>
          </header>
          <div className="security-table-wrap">
            <table className="security-table security-flow">
              <thead>
                <tr>
                  <th>场景</th>
                  <th>发送什么</th>
                  <th>不发送 / 约束</th>
                  <th>何时触发</th>
                </tr>
              </thead>
              <tbody>
                {AI_FLOWS.map((flow) => (
                  <tr key={flow.scene}>
                    <td>
                      <strong>{flow.scene}</strong>
                    </td>
                    <td>{flow.sends}</td>
                    <td>{flow.notSends}</td>
                    <td>{flow.trigger}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="security-list">
            <li>
              请求只发往你在“AI 助手”中配置的 Base URL（自动拼 /chat/completions），由 Electron
              主进程发起；渲染层不持有明文 Key。不经过 WindowRecipe 自建服务器，也没有默认隐藏的上传端点。
            </li>
            <li>
              第三方模型服务如何保存与使用请求数据，取决于该服务的条款与隐私政策；涉及真实工作内容前请评估是否适合发送给对应服务商。
            </li>
            <li>
              本页与文档只描述程序本身的数据流，不构成对第三方模型服务或法律合规性的承诺。若将教程交给 AI
              检查或整理，仅在你主动点击后才发起请求；关闭 AI 助手后不产生任何 AI 网络请求。
            </li>
          </ul>
        </section>

        <section id="human" className="card security-card">
          <header className="security-head">
            <span className="overview-card-icon icon-green">
              <Lock size={18} aria-hidden="true" />
            </span>
            <h3>五、人工决定与可逆性</h3>
          </header>
          <ul className="security-list">
            <li>
              <strong>AI 初稿：</strong>只写满足“仍是草稿、未人工改、纯文本无格式、revision/generation
              守卫一致”的步骤；人工修改或确认过的步骤自动跳过，AI 失败时保留本地模板。
            </li>
            <li>
              <strong>AI 帮检查：</strong>
              完全只读。发现不作为事实定论，会区分“文字依据/截图依据/推断/推测”，未检查或未配置视觉模型的部分明确标记“未检查”，不猜测截图。
            </li>
            <li>
              <strong>AI 整理建议：</strong>AI
              只生成合并/拆分/补全建议；你逐条点击并确认后才调用主进程应用；应用前校验所有相关步骤 revision
              与生成时一致，冲突则拒绝且不写入；合并/拆分会把原内容归档到历史版本，便于回滚；被合并的第二步进入已合并状态，不再出现在有效步骤中。
            </li>
            <li>
              <strong>导出预检：</strong>
              由确定性规则执行（缺截图、缺标题/描述、未确认、未查敏感信息、已打码却无有效遮罩等一律阻断），服务端导出前重新读数据库判定；不依赖
              AI 判断。
            </li>
          </ul>
        </section>

        <section id="limits" className="card security-card">
          <header className="security-head">
            <span className="overview-card-icon icon-amber">
              <AlertTriangle size={18} aria-hidden="true" />
            </span>
            <h3>六、已知边界与注意事项</h3>
          </header>
          <ul className="security-list">
            <li>
              <strong>不是完整的防泄漏产品。</strong>
              密码框自动遮挡不能替代人工自查；截图里可能出现账号、路径、聊天内容或其他敏感信息，导出前请自行检查并打码。
            </li>
            <li>
              <strong>权限限制。</strong>
              以管理员身份运行的应用、部分浏览器/自绘/远程桌面控件，可能无法读取控件名称或文本；此时描述会退化为窗口
              + 动作并明确标记，需人工补充。
            </li>
            <li>
              <strong>本机存储。</strong>非 API Key 的数据库、截图、导出文件未加密；能登录当前 Windows
              账户或读取该磁盘的人可能访问这些文件。请保护 Windows 登录凭据并视需要启用磁盘加密。
            </li>
            <li>
              <strong>真实性边界。</strong>AI 审校可能漏报或误报；自动化测试使用本地 Mock
              模型验证流程与降级，尚待你用真实服务做出题/验收并提供证据。请把 AI
              结果当作待核对的建议，而不是最终裁定。
            </li>
            <li>
              <strong>网页与导出物。</strong>HTML 导出为自包含文件（内联 CSS、base64 图片、无脚本、CSP
              限制外链）；PDF/HTML/Markdown
              请自行确认保存与分发位置。分享到公网前，请检查导出物中是否仍含个人信息。
            </li>
            <li>
              <strong>不包含的采集。</strong>
              不录视频、不自动重放操作、不录摄像头/麦克风、不做后台静默截图；仅在录制中采集上述事件。
            </li>
          </ul>
        </section>

        <section id="doc" className="card security-card">
          <header className="security-head">
            <span className="overview-card-icon icon-navy">
              <FileText size={18} aria-hidden="true" />
            </span>
            <h3>七、文档同步与反馈</h3>
          </header>
          <p className="security-p">
            本页与仓库内 <span className="mono">docs/security-privacy.md</span>{' '}
            使用同一版本的数据流说明；该文档还会在每次迭代更新时补充新增的权限或外部请求。若发现实际行为与上述说明不一致，应以可复现的实际行为为准，并记录问题、复现步骤与修复计划。
          </p>
          <p className="security-p">
            你可以随时在“AI 助手”页关闭 AI 助手、清除文本或视觉 API
            Key、关闭视觉模型；也可以在“导出记录”中定位并自行删除导出成品。WindowRecipe 不会把“关闭
            AI”解释为“同意发送”。
          </p>
          <div className="security-badges">
            <span>
              <Check size={14} aria-hidden="true" /> 无遥测
            </span>
            <span>
              <Check size={14} aria-hidden="true" /> 无账号
            </span>
            <span>
              <Check size={14} aria-hidden="true" /> 截图默认不上传
            </span>
            <span>
              <Trash2 size={14} aria-hidden="true" /> 可定位导出成品
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
