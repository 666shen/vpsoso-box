import { AlertTriangle } from "lucide-react";

import { Button } from "@/shadcn-bridge/heroui/button";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/shadcn-bridge/heroui/modal";

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmColor?: "danger" | "warning" | "primary";
  loading?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Branded in-app confirmation modal replacing native browser window.confirm dialogs. */
export function ConfirmModal({
  isOpen,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  confirmColor = "danger",
  loading = false,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      placement="center"
      size="md"
      onOpenChange={(open) => {
        if (!open && !loading) onClose();
      }}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2 pb-1">
          <span
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
              confirmColor === "danger"
                ? "bg-danger/12 text-danger"
                : confirmColor === "warning"
                  ? "bg-warning/15 text-warning-700 dark:text-warning"
                  : "bg-primary/12 text-primary"
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
          </span>
          <span className="text-base font-semibold text-foreground">
            {title}
          </span>
        </ModalHeader>
        <ModalBody className="py-2">
          <p className="whitespace-pre-line text-sm leading-relaxed text-default-600">
            {description}
          </p>
        </ModalBody>
        <ModalFooter className="pt-2">
          <Button isDisabled={loading} variant="light" onPress={onClose}>
            {cancelLabel}
          </Button>
          <Button color={confirmColor} isLoading={loading} onPress={onConfirm}>
            {confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
