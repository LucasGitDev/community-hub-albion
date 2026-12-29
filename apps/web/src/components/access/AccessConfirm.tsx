import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface AccessConfirmProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  confirmDisabled?: boolean;
  /** Conteúdo extra entre a descrição e os botões (uma confirmação explícita, por exemplo). */
  extra?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Confirmação da tela Acessos: sair com mudança, trocar de pessoa, tornar ou tirar admin. */
export function AccessConfirm({ open, title, description, confirmLabel, cancelLabel = "Cancelar", destructive = false, confirmDisabled = false, extra, onConfirm, onCancel }: AccessConfirmProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {extra}
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button variant={destructive ? "destructive" : "default"} disabled={confirmDisabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
