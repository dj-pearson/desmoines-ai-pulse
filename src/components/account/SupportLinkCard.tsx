import { Link } from "react-router-dom";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** The way from Settings to support conversations. Reads nothing itself. */
export function SupportLinkCard() {
  return (
    <Card id="support">
      <CardHeader>
        <CardTitle>Help and support</CardTitle>
        <CardDescription>Ask a question, or read and answer the replies to the ones you've sent.</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/support#your-requests">
            <MessageSquare className="mr-2 h-4 w-4" aria-hidden="true" />
            Your support requests
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
