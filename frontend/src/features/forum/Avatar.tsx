/** Foto de perfil: la pujada per l'usuari o, si no n'hi ha, un avatar generat (inicials sobre un degradat
 * determinista a partir del nom d'usuari). Mai fotos de persones reals per defecte. */
const PALETTES = [
  ["#427cb5", "#83b9e6"], ["#24466d", "#5f96cc"], ["#3a8f9a", "#8fd0cf"], ["#6b63b5", "#a9a2e6"],
  ["#c0675a", "#f0a99a"], ["#5c8f4a", "#a8d49a"], ["#b5843a", "#f0c98a"], ["#9a4f86", "#dca2cf"],
];

function hash(text: string) {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

export function initials(username: string) {
  const parts = username.replace(/[0-9]+/g, " ").split(/[._\s]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0][0] + parts[1][0] : (parts[0] ?? username).slice(0, 2);
  return letters.toUpperCase();
}

export default function Avatar({ username, avatar, size = 40, className = "" }: {
  username: string;
  avatar?: string | null;
  size?: number;
  className?: string;
}) {
  const style = { width: size, height: size, minWidth: size, fontSize: Math.round(size * 0.38) };
  if (avatar) {
    return <img className={`avatar ${className}`} src={avatar} alt="" width={size} height={size} style={style} loading="lazy" />;
  }
  const [from, to] = PALETTES[hash(username) % PALETTES.length];
  return (
    <span className={`avatar avatar-generated ${className}`} aria-hidden="true"
      style={{ ...style, background: `linear-gradient(135deg, ${from}, ${to})` }}>
      {initials(username)}
    </span>
  );
}
