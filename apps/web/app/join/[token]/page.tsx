import CompanyEntry from '@/components/CompanyEntry';

export const metadata = { title: 'Join an organisation | Product OS', referrer: 'no-referrer' };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  return <CompanyEntry invite={(await params).token} />;
}
