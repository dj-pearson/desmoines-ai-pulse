import React, { useEffect, useRef, useState } from 'react';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useContactForm, InquiryType } from "@/hooks/useContactForm";
import { useAuth } from "@/hooks/useAuth";
import { useProfile } from "@/hooks/useProfile";
import SEOHead from "@/components/SEOHead";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Mail, Phone, Send, MessageSquare, Megaphone, HelpCircle, ThumbsUp, CheckCircle } from "lucide-react";
import { SpriteIcon } from "@/components/ui/SpriteIcon";

const inquiryTypes: { value: InquiryType; label: string; icon: React.ReactNode; description: string }[] = [
  {
    value: 'general',
    label: 'General Inquiry',
    icon: <MessageSquare className="w-5 h-5" />,
    description: 'Questions about our platform or services'
  },
  {
    value: 'support',
    label: 'Support',
    icon: <HelpCircle className="w-5 h-5" />,
    description: 'Technical issues or account help'
  },
  {
    value: 'feedback',
    label: 'Feedback',
    icon: <ThumbsUp className="w-5 h-5" />,
    description: 'Share your thoughts and suggestions'
  },
  {
    value: 'business',
    label: 'Business Inquiry',
    icon: <SpriteIcon name="building-2" className="w-5 h-5" />,
    description: 'Partnership or collaboration opportunities'
  },
  {
    value: 'advertising',
    label: 'Advertising',
    icon: <Megaphone className="w-5 h-5" />,
    description: 'Promote your business with us'
  },
];

/**
 * Google and Apple send full_name; email sign-up stores the two parts. Someone
 * who added their name in Profile has it on the profile row and nowhere else.
 */
function accountName(
  user: { user_metadata?: Record<string, unknown> } | null | undefined,
  profile: { first_name: string | null; last_name: string | null } | null | undefined,
): string {
  const meta = user?.user_metadata ?? {};
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const parts = (first: unknown, last: unknown) => [text(first), text(last)].filter(Boolean).join(' ');
  return (
    text(meta.full_name) ||
    parts(meta.first_name, meta.last_name) ||
    parts(profile?.first_name, profile?.last_name)
  );
}

export default function Contact() {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { submitContactForm, loading } = useContactForm();
  const [submitted, setSubmitted] = useState(false);

  const [formData, setFormData] = useState({
    name: accountName(user, profile),
    email: user?.email || '',
    phone: '',
    subject: '',
    message: '',
    inquiry_type: 'general' as InquiryType
  });

  // The session and the profile resolve after the first render. Fill in what they know
  // then, but never over something the person has typed or cleared.
  const touched = useRef(new Set<string>());
  useEffect(() => {
    if (!user) return;
    setFormData(prev => ({
      ...prev,
      name: touched.current.has('name') ? prev.name : accountName(user, profile),
      email: touched.current.has('email') ? prev.email : user.email || '',
    }));
  }, [user, profile]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const success = await submitContactForm(formData, {
      sourcePage: '/contact'
    });

    if (success) {
      setSubmitted(true);
      touched.current.clear();
      setFormData({
        name: accountName(user, profile),
        email: user?.email || '',
        phone: '',
        subject: '',
        message: '',
        inquiry_type: 'general'
      });
    }
  };

  const handleChange = (field: string, value: string) => {
    touched.current.add(field);
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  return (
    <>
      <SEOHead
        title="Contact Us - Des Moines Insider"
        description="Get in touch with Des Moines Insider. We're here to help with questions about events, restaurants, business partnerships, advertising, and more."
        keywords={["contact Des Moines Insider", "get in touch", "support", "business partnership", "advertising"]}
      />

      <div className="min-h-screen bg-background">
        <div className="container mx-auto px-4 py-8">
          <div className="max-w-6xl mx-auto">
            <Breadcrumbs
              className="mb-4"
              items={[
                { label: "Home", href: "/" },
                { label: "Contact" },
              ]}
            />

            {/* Hero Section */}
            <div className="text-center space-y-4 mb-12">
              <h1 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-bold">
                Get in <span className="text-primary">Touch</span>
              </h1>
              <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
                Have a question, suggestion, or want to partner with us?
                We'd love to hear from you!
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Contact Form. First, so a phone does not scroll past three cards
                  of addresses to reach it; the desktop layout keeps it on the right. */}
              <div className="lg:order-2 lg:col-span-2">
                <Card>
                  <CardHeader>
                    <CardTitle as="h2" className="flex items-center gap-2">
                      <MessageSquare className="w-5 h-5" />
                      Send Us a Message
                    </CardTitle>
                    <CardDescription>
                      Fill out the form below and we'll get back to you as soon as possible.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {submitted ? (
                      <div className="text-center py-12 space-y-4">
                        <div className="w-16 h-16 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mx-auto">
                          <CheckCircle className="w-8 h-8 text-green-600 dark:text-green-400" />
                        </div>
                        <h3 className="text-2xl font-bold">Message Sent!</h3>
                        <p className="text-muted-foreground max-w-md mx-auto">
                          Thank you for reaching out. We've received your message and will get back to you within 24-48 hours.
                        </p>
                        <Button
                          variant="outline"
                          onClick={() => setSubmitted(false)}
                          className="mt-4"
                        >
                          Send Another Message
                        </Button>
                      </div>
                    ) : (
                      <form onSubmit={handleSubmit} className="space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <label htmlFor="name" className="text-sm font-medium">
                              Name <span className="text-destructive">*</span>
                            </label>
                            <Input
                              id="name"
                              placeholder="Your name"
                              value={formData.name}
                              onChange={(e) => handleChange('name', e.target.value)}
                              required
                              autoComplete="name"
                              aria-required="true"
                            />
                          </div>

                          <div className="space-y-2">
                            <label htmlFor="email" className="text-sm font-medium">
                              Email <span className="text-destructive">*</span>
                            </label>
                            <Input
                              id="email"
                              type="email"
                              placeholder="your@email.com"
                              value={formData.email}
                              onChange={(e) => handleChange('email', e.target.value)}
                              required
                              autoComplete="email"
                              aria-required="true"
                            />
                          </div>

                          <div className="space-y-2">
                            <label htmlFor="phone" className="text-sm font-medium">
                              Phone <span className="text-muted-foreground">(optional)</span>
                            </label>
                            <Input
                              id="phone"
                              type="tel"
                              placeholder="(515) 555-0123"
                              value={formData.phone}
                              onChange={(e) => handleChange('phone', e.target.value)}
                              autoComplete="tel"
                            />
                          </div>

                          <div className="space-y-2">
                            <label htmlFor="inquiry_type" className="text-sm font-medium">
                              Inquiry Type
                            </label>
                            <Select
                              value={formData.inquiry_type}
                              onValueChange={(value) => handleChange('inquiry_type', value)}
                            >
                              <SelectTrigger id="inquiry_type" aria-label="Select inquiry type">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {inquiryTypes.map((type) => (
                                  <SelectItem key={type.value} value={type.value}>
                                    {type.label}
                                  </SelectItem>
                                ))}
                                <SelectItem value="other">Other</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>

                        <div className="space-y-2">
                          <label htmlFor="subject" className="text-sm font-medium">
                            Subject <span className="text-muted-foreground">(optional)</span>
                          </label>
                          <Input
                            id="subject"
                            placeholder="What's this about?"
                            value={formData.subject}
                            onChange={(e) => handleChange('subject', e.target.value)}
                          />
                        </div>

                        <div className="space-y-2">
                          <label htmlFor="message" className="text-sm font-medium">
                            Message <span className="text-destructive">*</span>
                          </label>
                          <Textarea
                            id="message"
                            placeholder="Tell us what's on your mind..."
                            value={formData.message}
                            onChange={(e) => handleChange('message', e.target.value)}
                            rows={6}
                            required
                            aria-required="true"
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <p className="text-sm text-muted-foreground">
                            <span className="text-destructive">*</span> Required fields
                          </p>
                          <Button type="submit" disabled={loading} size="lg">
                            {loading ? (
                              <>Sending...</>
                            ) : (
                              <>
                                <Send className="w-4 h-4 mr-2" />
                                Send Message
                              </>
                            )}
                          </Button>
                        </div>
                      </form>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Contact Information */}
              <div className="lg:col-span-1 space-y-6">
                {/* Quick Contact Cards */}
                <Card>
                  <CardHeader>
                    <CardTitle as="h2" className="text-lg">Contact Information</CardTitle>
                    <CardDescription>Reach out to us directly</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex items-start gap-3">
                      <Mail className="w-5 h-5 text-primary mt-0.5" />
                      <div>
                        <p className="font-medium">General inquiries</p>
                        <a
                          href="mailto:hello@desmoinesinsider.com"
                          className="text-muted-foreground underline hover:text-primary transition-colors"
                        >
                          hello@desmoinesinsider.com
                        </a>
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <SpriteIcon name="map-pin" className="w-5 h-5 text-primary mt-0.5" />
                      <div>
                        <p className="font-medium">Mailing address</p>
                        <address className="not-italic text-muted-foreground">
                          Des Moines Insider<br />
                          Des Moines, Iowa, USA
                        </address>
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <SpriteIcon name="clock" className="w-5 h-5 text-primary mt-0.5" />
                      <div>
                        <p className="font-medium">Response time</p>
                        <p className="text-muted-foreground">Within 24-48 hours</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Dedicated legal + compliance contact channels. Separating
                    these makes it easier for regulators, counsel, and rights
                    holders to reach us and supports CAN-SPAM, DMCA, and
                    CCPA/GDPR response-time requirements. */}
                <Card>
                  <CardHeader>
                    <CardTitle as="h2" className="text-lg">Legal &amp; compliance</CardTitle>
                    <CardDescription>
                      Use the address that matches your concern so we can route
                      it to the right person.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div>
                      <p className="font-medium text-foreground">Privacy requests (CCPA / GDPR)</p>
                      <a
                        href="mailto:privacy@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        privacy@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">DMCA / copyright</p>
                      <a
                        href="mailto:dmca@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        dmca@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">Abuse / acceptable-use reports</p>
                      <a
                        href="mailto:abuse@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        abuse@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">Security disclosures</p>
                      <a
                        href="mailto:security@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        security@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">Billing &amp; refunds</p>
                      <a
                        href="mailto:billing@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        billing@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">DPA / B2B legal</p>
                      <a
                        href="mailto:legal@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        legal@desmoinesinsider.com
                      </a>
                    </div>
                    <div>
                      <p className="font-medium text-foreground">Unsubscribe</p>
                      <a
                        href="mailto:unsubscribe@desmoinesinsider.com"
                        className="text-muted-foreground underline hover:text-primary transition-colors"
                      >
                        unsubscribe@desmoinesinsider.com
                      </a>
                    </div>
                  </CardContent>
                </Card>

                {/* Inquiry Type Cards */}
                <Card>
                  <CardHeader>
                    <CardTitle as="h2" className="text-lg">How Can We Help?</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {inquiryTypes.map((type) => (
                      <button
                        key={type.value}
                        onClick={() => handleChange('inquiry_type', type.value)}
                        className={`w-full text-left p-3 rounded-lg border transition-all ${
                          formData.inquiry_type === type.value
                            ? 'border-primary bg-primary/5'
                            : 'border-border hover:border-primary/50'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <div className={formData.inquiry_type === type.value ? 'text-primary' : 'text-muted-foreground'}>
                            {type.icon}
                          </div>
                          <div>
                            <p className="font-medium text-sm">{type.label}</p>
                            <p className="text-xs text-muted-foreground">{type.description}</p>
                          </div>
                        </div>
                      </button>
                    ))}
                  </CardContent>
                </Card>

                {/* Quick Links */}
                <Card>
                  <CardHeader>
                    <CardTitle as="h2" className="text-lg">Quick Links</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <a
                      href="/business-partnership"
                      className="block p-2 rounded hover:bg-muted transition-colors text-sm"
                    >
                      <SpriteIcon name="building-2" className="w-4 h-4 inline mr-2" />
                      Business Partnership
                    </a>
                    <a
                      href="/advertise"
                      className="block p-2 rounded hover:bg-muted transition-colors text-sm"
                    >
                      <Megaphone className="w-4 h-4 inline mr-2" />
                      Advertise With Us
                    </a>
                    <a
                      href="/pricing"
                      className="block p-2 rounded hover:bg-muted transition-colors text-sm"
                    >
                      <CheckCircle className="w-4 h-4 inline mr-2" />
                      Subscription Plans
                    </a>
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
