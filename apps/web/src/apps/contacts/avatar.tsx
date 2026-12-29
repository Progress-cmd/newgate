import { initials } from '../../shell/account-menu.tsx';

/** Photo d'un contact, ou ses initiales. Décorative : le nom est toujours écrit à côté. */
export function Avatar({
  name,
  photo,
  small = false,
}: {
  name: string;
  photo: string | undefined;
  small?: boolean;
}) {
  const size = small ? 'size-10 text-sm' : 'size-16 text-xl';
  if (photo !== undefined) {
    return <img src={photo} alt="" className={`${size} shrink-0 rounded-full object-cover`} />;
  }
  return (
    <span
      aria-hidden="true"
      className={`grid ${size} shrink-0 place-items-center rounded-full bg-tint font-semibold text-accent`}
    >
      {initials(name)}
    </span>
  );
}
