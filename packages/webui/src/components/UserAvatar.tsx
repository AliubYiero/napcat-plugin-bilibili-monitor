/**
 * 用户头像单元 (圆形容器 + 首字母占位)
 *
 * 图片加载失败时把 img 隐藏, 露出底下的首字母占位, 不留破图。
 * 尺寸与圆角逐字沿用直播与合集两处表格: h-8 w-8 / rounded-full。
 */
interface UserAvatarProps {
    /** 展示名; 取首字符作占位 */
    name: string;
    /** 头像 URL; 空串时只画占位 */
    avatar: string;
}

export default function UserAvatar({
    name,
    avatar,
}: UserAvatarProps) {
    return (
        <div className="relative flex h-8 w-8 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-xs text-gray-400 dark:bg-white/[0.06]">
            {name.slice(0, 1)}
            {avatar && (
                <img
                    src={avatar}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                        event.currentTarget.style.display = 'none';
                    }}
                />
            )}
        </div>
    );
}
