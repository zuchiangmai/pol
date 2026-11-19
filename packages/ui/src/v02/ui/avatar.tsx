/* 头像：名片上的那一个（src/lib/avatar.ts）。DiceBear 按种子画、铺着按种子挑的底色；上传的照片按指纹取；没选过的按身份号画默认的小人 */
import { avatarSrc } from "../lib/avatar.ts";
import type { Card } from "../lib/card-core.ts";
import "./tokens.css";
import "./avatar.css";

export type AvatarProps = { avatar: Card["avatar"]; owner: string; fileUrl: (hash: string) => string; size?: number; className?: string };

export function Avatar({ avatar, owner, fileUrl, size = 64, className }: AvatarProps) {
  return <img className={className ? `ui-avatar ${className}` : "ui-avatar"} src={avatarSrc(avatar, owner, fileUrl)} alt="" width={size} height={size} />;
}
