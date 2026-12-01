import { redirect } from 'next/navigation';

export default function LegacyQuickExpenseRedirect() {
  redirect('/snap');
}
