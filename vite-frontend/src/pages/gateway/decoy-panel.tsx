import type { DecoyPreviewResponse, DecoyTemplateApiItem } from "@/api/types";

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
  Copy,
  Eye,
  FileCode2,
  FolderArchive,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";

import {
  deleteGatewayDecoy,
  listGatewayDecoys,
  previewGatewayDecoy,
  uploadGatewayDecoy,
} from "@/api";
import { ConfirmModal } from "@/components/confirm-modal";
import { RowActionButton } from "@/components/page-kit";
import { Button } from "@/shadcn-bridge/heroui/button";
import { Chip } from "@/shadcn-bridge/heroui/chip";
import { Input } from "@/shadcn-bridge/heroui/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";
import { copyWithToast } from "@/utils/clipboard";

const AI_PROMPTS = [
  {
    key: "ai_mirror",
    title: "AI 开源模型权重镜像站",
    tag: "大文件下载流量特征",
    prompt:
      "请帮我生成一个单文件 index.html（内联全部 CSS 与少量交互 JS，不依赖任何外部 CDN）。主题是一个专业的「开源 AI 模型与数据集边缘镜像站（EdgeWeights Hub）」，包含顶部导航、搜索过滤框、6 个真实感强的开源模型卡片（如 Llama-3、Qwen2.5、DeepSeek、Whisper 的 GGUF/Safetensors 大小与 SHA256）、节点同步状态与页脚版权，深色科技风格，视觉精致逼真，直接输出完整 HTML 代码。",
  },
  {
    key: "media_gallery",
    title: "4K 摄影与设计素材库",
    tag: "图片 / 媒体高带宽特征",
    prompt:
      "请帮我生成一个单文件 index.html（内联全部 CSS 与交互 JS，使用纯 CSS 渐变/SVG 占位图形，不依赖外链图片和外部 CDN）。主题是一个面向设计师的「4K 无损摄影与 RAW 素材作品集展示站（Lumina Archive）」，包含分类筛选、作品网格卡片、分辨率与 RAW 文件体积标注、下载详情弹窗，极简画廊美学，直接输出完整 HTML 代码。",
  },
  {
    key: "cloud_drive",
    title: "企业对象存储 / 文档共享页",
    tag: "云盘 / 同步流量特征",
    prompt:
      "请帮我生成一个单文件 index.html（内联全部 CSS 与少量 JS，不依赖外部 CDN）。主题是一个「企业级只读对象存储与科研数据归档门户（VaultSync Mirror）」，包含目录树导航、文件列表（文件名、类型、大小、更新时间、校验码）、容量与吞吐状态条，简洁现代的浅色 SaaS 风格，直接输出完整 HTML 代码。",
  },
  {
    key: "course_portal",
    title: "在线视频与技术公开课站",
    tag: "音视频流媒体特征",
    prompt:
      "请帮我生成一个单文件 index.html（内联全部 CSS 与交互 JS，不依赖外部 CDN）。主题是一个「计算机与云原生技术公开课视频平台（DevStream Academy）」，包含课程封面、章节目录、讲师简介、高清画质标识和视频播放占位区，风格专业自然，直接输出完整 HTML 代码。",
  },
];

function formatBytes(n: number): string {
  if (!n || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;

  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

interface Props {
  onChanged?: () => void;
}

/**
 * 全局 Reality 自有伪装站模板库：
 * 支持上传单文件 .html 或静态站点 .zip（≤ 5MB），所有服务器的 443 网关均可直接选用并自动同步。
 */
export function DecoySitesPanel({ onChanged }: Props) {
  const [templates, setTemplates] = useState<DecoyTemplateApiItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const [uploadDesc, setUploadDesc] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [updatingTarget, setUpdatingTarget] =
    useState<DecoyTemplateApiItem | null>(null);
  const [showPrompts, setShowPrompts] = useState(false);
  const [preview, setPreview] = useState<DecoyPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [deleting, setDeleting] = useState<DecoyTemplateApiItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listGatewayDecoys();

      if (res.code === 0 && Array.isArray(res.data)) {
        setTemplates(res.data);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFileChange = (file: File | null) => {
    setSelectedFile(file);
    if (file && !uploadName.trim()) {
      const base = file.name.replace(/\.(html|htm|zip)$/i, "");

      setUploadName(base);
    }
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      toast.error("请先选择一个 .html 或 .zip 文件");

      return;
    }
    if (selectedFile.size > 5 * 1024 * 1024) {
      toast.error("文件超过 5MB 上限，请精简静态资源后重试");

      return;
    }
    setUploading(true);
    try {
      const res = await uploadGatewayDecoy(
        selectedFile,
        uploadName.trim(),
        uploadDesc.trim(),
        updatingTarget?.id,
      );

      if (res.code === 0) {
        toast.success(
          res.msg && res.msg !== "上传成功"
            ? res.msg
            : updatingTarget
              ? "伪装站模板已更新"
              : "伪装站模板已上传！可在任意服务器的「443 网关」或「新建 Reality 节点」直接选用",
        );
        setSelectedFile(null);
        setUploadName("");
        setUploadDesc("");
        setUpdatingTarget(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        await load();
        onChanged?.();
      } else {
        toast.error(res.msg || "上传失败");
      }
    } finally {
      setUploading(false);
    }
  };

  const startUpdateTemplate = (tpl: DecoyTemplateApiItem) => {
    setUpdatingTarget(tpl);
    setUploadName(tpl.name);
    setUploadDesc(tpl.description || "");
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  };

  const cancelUpdateTemplate = () => {
    setUpdatingTarget(null);
    setUploadName("");
    setUploadDesc("");
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const openPreview = async (tpl: DecoyTemplateApiItem) => {
    setPreviewLoading(true);
    setPreview({
      id: tpl.id,
      name: tpl.name,
      builtin: tpl.builtin,
      html: "",
      files: [],
    });
    try {
      const res = await previewGatewayDecoy(tpl.id);

      if (res.code === 0 && res.data) {
        setPreview(res.data);
      } else {
        toast.error(res.msg || "加载预览失败");
        setPreview(null);
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      const res = await deleteGatewayDecoy(deleting.id);

      if (res.code === 0) {
        toast.success("已删除伪装站模板");
        setDeleting(null);
        await load();
        onChanged?.();
      } else {
        toast.error(res.msg || "删除失败");
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* 原理说明与上传区 */}
      <div className="rounded-xl border border-border bg-content1 p-4 shadow-[0_1px_2px_rgba(60,42,20,0.04)] space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">
                自有伪装站模板库（全局共享 · 自动下发到各服务器）
              </h2>
            </div>
            <p className="text-xs leading-relaxed text-default-500">
              伪装站越逼真、业务越符合
              <strong className="text-foreground">大流量特征</strong>
              （如 AI 模型镜像、4K 素材库、网盘归档、在线课程等），Reality
              抗主动探测效果越好。建议用 AI 生成专属单文件页面后上传：支持单个{" "}
              <span className="font-mono font-medium text-foreground">
                .html
              </span>{" "}
              或含{" "}
              <span className="font-mono font-medium text-foreground">
                index.html
              </span>{" "}
              的纯静态{" "}
              <span className="font-mono font-medium text-foreground">
                .zip
              </span>{" "}
              压缩包（≤ 5MB，禁止后端脚本）。
            </p>
          </div>
          <Button
            color="primary"
            size="sm"
            startContent={<Sparkles className="h-3.5 w-3.5" />}
            variant="flat"
            onPress={() => setShowPrompts((v) => !v)}
          >
            {showPrompts ? "收起 AI 提示词" : "AI 生成伪装站提示词"}
          </Button>
        </div>

        {showPrompts && (
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-primary/25 bg-primary/5 p-3 md:grid-cols-2">
            {AI_PROMPTS.map((item) => (
              <div
                key={item.key}
                className="flex flex-col justify-between gap-2 rounded-lg border border-divider bg-content1 p-2.5"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {item.title}
                    </span>
                    <span className="rounded bg-default-100 px-1.5 py-0.5 text-[10px] text-default-600">
                      {item.tag}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-default-500">
                    {item.prompt}
                  </p>
                </div>
                <Button
                  size="sm"
                  startContent={<Copy className="h-3 w-3" />}
                  variant="bordered"
                  onPress={() =>
                    void copyWithToast(
                      item.prompt,
                      `已复制「${item.title}」提示词，直接发给 AI 生成 index.html 后上传即可！`,
                    )
                  }
                >
                  一键复制提示词
                </Button>
              </div>
            ))}
          </div>
        )}

        {/* 上传 / 覆盖更新表单 */}
        {updatingTarget && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/8 px-3 py-2 text-xs">
            <span className="text-foreground">
              正在覆盖更新模板：
              <strong className="font-semibold text-primary">
                {updatingTarget.name}
              </strong>
              （重新选择 .html / .zip 上传后，将自动后台同步至所有引用该模板的
              443 网关）
            </span>
            <Button size="sm" variant="light" onPress={cancelUpdateTemplate}>
              取消更新
            </Button>
          </div>
        )}
        <div className="grid grid-cols-1 items-end gap-2.5 rounded-lg border border-dashed border-divider bg-surface-subtle/40 p-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto]">
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-default-600">
              {updatingTarget
                ? "选择新文件覆盖（.html 或 .zip，≤ 5MB）"
                : "选择文件（.html 或 .zip，≤ 5MB）"}
            </span>
            <input
              ref={fileInputRef}
              accept=".html,.htm,.zip"
              className="block w-full cursor-pointer rounded-lg border border-divider bg-content1 px-2.5 py-1.5 text-xs text-foreground file:mr-2.5 file:rounded-md file:border-0 file:bg-primary/10 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-primary"
              type="file"
              onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
            />
          </div>
          <Input
            label="模板名称"
            placeholder="例如：我的 4K 素材展示站"
            size="sm"
            value={uploadName}
            variant="bordered"
            onChange={(e) => setUploadName(e.target.value)}
          />
          <Input
            label="说明（可选）"
            placeholder="例如：AI 生成的深色静态展示页"
            size="sm"
            value={uploadDesc}
            variant="bordered"
            onChange={(e) => setUploadDesc(e.target.value)}
          />
          <Button
            color="primary"
            isDisabled={!selectedFile}
            isLoading={uploading}
            size="sm"
            startContent={<Upload className="h-3.5 w-3.5" />}
            onPress={() => void handleUpload()}
          >
            {updatingTarget ? "保存并覆盖更新" : "上传模板"}
          </Button>
        </div>
      </div>

      {/* 模板列表 */}
      <div className="overflow-hidden rounded-xl border border-border bg-content1 shadow-[0_1px_2px_rgba(60,42,20,0.04)]">
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <span className="text-xs font-semibold text-foreground">
            可用伪装站模板（{templates.length}）
          </span>
          <span className="text-[11px] text-default-400">
            在「② 443 网关」或「新建 Reality 节点（模式①）」下拉选用即可自动同步
          </span>
        </div>

        {loading ? (
          <div className="p-6 text-center text-xs text-default-400">
            正在加载伪装站模板...
          </div>
        ) : (
          <div className="divide-y divide-divider">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-subtle"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tpl.fileCount > 1 ? (
                      <FolderArchive className="h-3.5 w-3.5 shrink-0 text-primary" />
                    ) : (
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                    <span className="text-xs font-semibold text-foreground">
                      {tpl.name}
                    </span>
                    <Chip
                      color={tpl.builtin ? "default" : "primary"}
                      size="sm"
                      variant="flat"
                    >
                      {tpl.builtin ? "内置" : "自定义"}
                    </Chip>
                    {tpl.usedByCount > 0 && (
                      <Chip color="success" size="sm" variant="flat">
                        已用于 {tpl.usedByCount} 个域名
                      </Chip>
                    )}
                    <span className="font-mono text-[11px] text-default-400">
                      {tpl.fileCount} 个文件 · {formatBytes(tpl.sizeBytes)}
                    </span>
                  </div>
                  {tpl.description && (
                    <p className="text-[11px] text-default-500">
                      {tpl.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <RowActionButton onPress={() => void openPreview(tpl)}>
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3 w-3" />
                      预览效果
                    </span>
                  </RowActionButton>
                  {!tpl.builtin && (
                    <>
                      <RowActionButton onPress={() => startUpdateTemplate(tpl)}>
                        <span className="inline-flex items-center gap-1 text-primary">
                          <Upload className="h-3 w-3" />
                          覆盖更新
                        </span>
                      </RowActionButton>
                      <RowActionButton onPress={() => setDeleting(tpl)}>
                        <span className="inline-flex items-center gap-1 text-danger">
                          <Trash2 className="h-3 w-3" />
                          删除
                        </span>
                      </RowActionButton>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 预览弹窗 */}
      <Modal
        isDismissable
        isOpen={Boolean(preview)}
        size="5xl"
        onOpenChange={(open) => !open && setPreview(null)}
      >
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader className="flex flex-wrap items-center justify-between gap-2">
                <span>伪装站效果预览 — {preview?.name || ""}</span>
                {preview && preview.files.length > 0 && (
                  <span className="text-xs font-normal text-default-400">
                    共 {preview.files.length} 个静态文件
                  </span>
                )}
              </ModalHeader>
              <ModalBody className="pb-2">
                {previewLoading ? (
                  <div className="flex h-[65vh] items-center justify-center text-xs text-default-400">
                    正在渲染预览...
                  </div>
                ) : (
                  <iframe
                    className="h-[68vh] w-full rounded-lg border border-divider bg-white"
                    sandbox="allow-scripts"
                    srcDoc={preview?.html || ""}
                    title={preview?.name || "decoy-preview"}
                  />
                )}
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={onClose}>
                  关闭
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <ConfirmModal
        confirmColor="danger"
        confirmLabel="确认删除"
        description={`确定删除自定义伪装站模板「${deleting?.name ?? ""}」吗？删除后无法恢复。`}
        isOpen={Boolean(deleting)}
        loading={deleteBusy}
        title="删除自定义伪装站模板"
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
