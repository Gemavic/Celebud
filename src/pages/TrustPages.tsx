// src/pages/TrustPages.tsx
// Trust & transparency pages required for Google News Publisher approval
// and general reader trust: About Us, Contact, and Editorial Standards.
import { useEffect } from 'react';
import { TERMS_BODY_HTML, TERMS_DESCRIPTION, TERMS_TITLE } from '../content/terms';
import { Link } from 'react-router-dom';
import { Header } from '../components/Header';
import { updateMetaTags } from '../utils/seo';
import { ArrowLeft, Mail, MapPin, MessageCircle, Newspaper, Shield, Users } from 'lucide-react';

// Crawlers get these pages fully rendered from the Prerender function, but a
// reader opening /about or /contact in a browser was still seeing the
// HOMEPAGE's title in the tab, because nothing here ever set one. Keep
// seoTitle/seoDescription matching the matching entry in STATIC_PAGES in
// supabase/functions/prerender/index.ts — the crawler version and the human
// version should say the same thing.
function TrustShell({
  title,
  subtitle,
  seoTitle,
  seoDescription,
  children,
}: {
  title: string;
  subtitle: string;
  seoTitle: string;
  seoDescription: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    updateMetaTags({ title: seoTitle, description: seoDescription, type: 'website' });
  }, [seoTitle, seoDescription]);

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="pt-28 pb-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          <Link to="/" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700 mb-6">
            <ArrowLeft className="w-4 h-4 mr-1" /> Back to Home
          </Link>
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8 sm:p-10">
            <h1 className="text-3xl font-bold text-gray-900 mb-2">{title}</h1>
            <p className="text-gray-500 mb-8">{subtitle}</p>
            <div className="prose prose-gray max-w-none space-y-5 text-gray-700 leading-relaxed">{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AboutPage() {
  return (
    <TrustShell
      title="About CelebUD"
      subtitle="Who we are and what we stand for"
      seoTitle="About CelebUD — Who We Are | CelebUD"
      seoDescription="CelebUD is a digital magazine for readers in Nigeria, Canada, the UK and the diaspora: news, entertainment, money and immigration, plus free tools. Operated by Gemavic Media in Ontario, Canada."
    >
      <p>
        <strong>CelebUD</strong> is a digital magazine for readers in Nigeria, Canada, the UK and
        the wider African diaspora. We cover news and politics, entertainment, society, money and
        immigration, and we build free tools for the decisions our readers face: moving abroad,
        funding their studies and managing their money across two countries.
      </p>
      <p>
        CelebUD is operated by <strong>Gemavic Media</strong>, based in Ontario, Canada. Every
        article is written by a named member of our team, and every byline links to that writer's
        profile and their other work.
      </p>
      <h2 className="text-xl font-bold text-gray-900 pt-2">What we publish</h2>
      <ul className="list-disc pl-5 space-y-1">
        <li><strong>News &amp; Politics</strong>: Nigeria, Canada and world affairs, explained for readers who live between them</li>
        <li><strong>Entertainment &amp; Society</strong>: music, film, celebrity culture and the communities behind them</li>
        <li><strong>Fin-Advisor</strong>: personal finance, insurance and tax guides, with free planning calculators</li>
        <li><strong>Originals</strong>: features, tributes, interviews and analysis written first-hand by our newsroom</li>
      </ul>
      <h2 className="text-xl font-bold text-gray-900 pt-2">Free tools</h2>
      <ul className="list-disc pl-5 space-y-1">
        <li><Link to="/move-to-canada" className="text-red-600 font-medium">Move to Canada toolkit</Link>: estimate your Express Entry score, compare it with the latest real draws and see proof of funds in your own currency</li>
        <li><Link to="/scholarships" className="text-red-600 font-medium">Scholarship Finder</Link>: international scholarships filtered by your nationality, with requirements and deadlines taken from each official website</li>
        <li><Link to="/trackers" className="text-red-600 font-medium">Trackers</Link>: official naira exchange rates, every Express Entry draw and the Bank of Canada rate, updated daily</li>
      </ul>
      <h2 className="text-xl font-bold text-gray-900 pt-2">How we work</h2>
      <p>
        We name our sources and link to them, and we take figures from official bodies such as
        central banks, IRCC and scholarship providers. When we get something wrong we correct it
        and say so on the article. Sponsored content is always labelled. Our full approach is in our{' '}
        <Link to="/editorial-standards" className="text-red-600 font-medium">Editorial Standards</Link>.
      </p>
      <p>
        Want to join our reporting team? <Link to="/reporters/apply" className="text-red-600 font-medium">Apply here</Link>.
        For everything else, see our <Link to="/contact" className="text-red-600 font-medium">Contact page</Link> or
        read our <Link to="/editorial-standards" className="text-red-600 font-medium">Editorial Standards</Link>.
      </p>
    </TrustShell>
  );
}

export function ContactPage() {
  return (
    <TrustShell
      title="Contact Us"
      subtitle="We read everything — questions, tips, corrections, and partnerships"
      seoTitle="Contact Us — Tips, Corrections & Partnerships | CelebUD"
      seoDescription="Contact the CelebUD newsroom: editorial enquiries at info@celebud.com, SMS/WhatsApp +1 (437) 788-8011, news tips, corrections, advertising and partnerships. Based in Ontario, Canada."
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 not-prose">
        {[
          { icon: Mail, title: 'Editorial & General', body: 'info@celebud.com', href: 'mailto:info@celebud.com' },
          { icon: MessageCircle, title: 'SMS / WhatsApp', body: '+1 (437) 788-8011', href: 'tel:+14377888011' },
          { icon: Newspaper, title: 'News tips & corrections', body: 'Send story tips or request a correction', href: 'mailto:info@celebud.com?subject=News%20tip%20or%20correction' },
          { icon: MapPin, title: 'Location', body: 'Ontario, Canada', href: undefined },
        ].map((c) => (
          <div key={c.title} className="bg-gray-50 rounded-xl p-5 border border-gray-100">
            <c.icon className="w-5 h-5 text-red-600 mb-2" />
            <p className="font-semibold text-gray-900">{c.title}</p>
            {c.href ? (
              <a href={c.href} className="text-sm text-red-600 hover:text-red-700 break-all">{c.body}</a>
            ) : (
              <p className="text-sm text-gray-600">{c.body}</p>
            )}
          </div>
        ))}
      </div>
      <p className="pt-4">
        <strong>Corrections:</strong> if we got something wrong, tell us. Verified corrections are
        made promptly and noted on the article. See our{' '}
        <Link to="/editorial-standards" className="text-red-600 font-medium">Editorial Standards</Link> for
        how we handle accuracy.
      </p>
      <p>
        <strong>Advertising &amp; partnerships:</strong> reach a fast-growing audience across
        Africa and North America — email us with "Advertising" in the subject line.
      </p>
    </TrustShell>
  );
}

export function EditorialStandardsPage() {
  return (
    <TrustShell
      title="Editorial Standards"
      subtitle="How CelebUD reports, curates, attributes, and corrects"
      seoTitle="Editorial Standards — Accuracy, Attribution & Corrections | CelebUD"
      seoDescription="How CelebUD reports, curates, attributes and corrects: standards for accuracy and verification, attribution of curated stories, corrections policy, editorial independence and sponsored content labelling."
    >
      <div className="not-prose flex items-start gap-3 bg-red-50 border border-red-100 rounded-xl p-4 mb-2">
        <Shield className="w-5 h-5 text-red-600 mt-0.5 shrink-0" />
        <p className="text-sm text-gray-700">
          Our credibility is our product. These standards apply to every story published on CelebUD,
          whether originally reported or curated from other outlets.
        </p>
      </div>
      <h2 className="text-xl font-bold text-gray-900">Accuracy &amp; verification</h2>
      <p>
        We verify facts before publishing. Where a story is developing, we say so plainly and
        update it as facts emerge. Headlines must reflect the substance of the story.
      </p>
      <h2 className="text-xl font-bold text-gray-900">Attribution &amp; curation</h2>
      <p>
        Some CelebUD stories are curated from other news organizations. Curated stories always
        identify the original publisher, and the CelebUD staff member shown on such stories is
        credited as the <em>curator</em>, not the original author. Original reporting is bylined
        by the reporter who wrote it.
      </p>
      <h2 className="text-xl font-bold text-gray-900">Corrections</h2>
      <p>
        When we publish an error, we correct the article promptly. Material corrections are noted
        within the article. To request a correction, use our{' '}
        <Link to="/contact" className="text-red-600 font-medium">Contact page</Link>.
      </p>
      <h2 className="text-xl font-bold text-gray-900">Independence &amp; sponsored content</h2>
      <p>
        Advertising never dictates editorial coverage. Sponsored or affiliate content is labeled
        as such wherever it appears.
      </p>
      <h2 className="text-xl font-bold text-gray-900">Our team</h2>
      <p className="not-prose flex items-center gap-2 text-gray-700">
        <Users className="w-4 h-4 text-red-600" />
        Every byline links to an author profile listing that reporter's coverage. Reporters join
        through a vetted <Link to="/reporters/apply" className="text-red-600 font-medium">application process</Link> reviewed
        by our Editor-in-Chief.
      </p>
    </TrustShell>
  );
}

export function TermsPage() {
  return (
    <TrustShell
      title="Terms of Use"
      subtitle="The rules for using CelebUD"
      seoTitle={TERMS_TITLE}
      seoDescription={TERMS_DESCRIPTION}
    >
      <div className="terms-body space-y-4 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:text-gray-900 [&_a]:text-red-600" dangerouslySetInnerHTML={{ __html: TERMS_BODY_HTML }} />
    </TrustShell>
  );
}
