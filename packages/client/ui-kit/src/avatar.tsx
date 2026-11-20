/* 头像：名片上的那一个（avatar-art.ts）。DiceBear 按种子画、铺着按种子挑的底色；上传的照片按指纹取；没选过的按身份号画默认的小人 */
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
