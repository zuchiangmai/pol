import { type AvatarChoice, avatarSrc } from "./avatar-art.ts";
import "@pol/ui-theme/tokens.css";
import "./avatar.css";

export type AvatarProps = {
  avatar: AvatarChoice | undefined;
  owner: string;
  fileUrl: (hash: string) => string;
  size?: number;
  className?: string;
};

export function Avatar({ avatar, owner, fileUrl, size = 64, className }: AvatarProps) {
  return (
    <img
      className={className ? `ui-avatar ${className}` : "ui-avatar"}
      src={avatarSrc(avatar, owner, fileUrl)}
      alt=""
      width={size}
      height={size}
    />
  );
}
