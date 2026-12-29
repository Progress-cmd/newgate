import { initials } from '../../shell/account-menu.tsx';

/** Photo d'un contact, ou ses initiales. Décorative : le nom est toujours écrit à côté. */
export function Avatar({ name, photo }: { name: string; photo: string | undefined }) {
  if (photo !== undefined) {
    return <img src={photo} alt="" className="size-16 shrink-0 rounded-full object-cover" />;
  }
  return (
    <span
      aria-hidden="true"
      className="grid size-16 shrink-0 place-items-center rounded-full bg-tint text-xl font-semibold text-accent"
    >
      {initials(name)}
    </span>
  );
}
